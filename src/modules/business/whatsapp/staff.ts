import type { TenantClient } from "../db/clients";
import { BookingError, cancelBooking, confirmBooking, rejectPayment, verifyPayment } from "../booking/engine";
import { addDays, localParts, zonedToUtc } from "../booking/time";
import { latestConversation, logMessage } from "./conversation";
import { formatMoney, formatRange, normalizeCommand, phoneDigits, renderTemplate, findBookingCode, samePhone } from "./format";
import { bookingVars, customerLabel, type Alert } from "./flow";
import type { WaPort } from "./port";
import { loadBusiness, type BusinessRef, type SessionRuntime } from "./runtime";

/*
 * Staff side, over WhatsApp, to the business number:
 *   OK BK-XXXXX            verify the pending payment (or approve pay-at-venue) → booking confirmed
 *   NO BK-XXXXX [reason]   reject the pending payment, or cancel the booking
 *   TODAY                  today's bookings
 *   STAFF                  this help
 * Senders are recognised by the phone numbers in the business's staff list. OK/NO need
 * "can verify payments". The owner can also type these in the number's own "message yourself" chat.
 */

export interface StaffActor {
    label: string;
    /** business id → may verify payments */
    businesses: Map<string, boolean>;
}

type Cmd = { kind: "ok" | "no"; code: string; reason?: string } | { kind: "today" } | { kind: "help" };

export function parseStaffCommand(text: string): Cmd | null {
    const t = normalizeCommand(text);
    if (t === "today" || t === "bookings today" || t === "today bookings") return { kind: "today" };
    if (t === "staff" || t === "staff help") return { kind: "help" };
    const m = /^(ok|okay|confirm|approve|no|reject|decline)\b/.exec(t);
    const code = findBookingCode(text);
    if (!m || !code) return null;
    if (["ok", "okay", "confirm", "approve"].includes(m[1])) return { kind: "ok", code };
    const reason = text.replace(/^\s*\S+\s+bk[\s-]?[a-z2-9]{5}\s*/i, "").trim();
    return { kind: "no", code, reason: reason || undefined };
}

/** Staff identity for a sender, or null if the number isn't on any staff list of this session's businesses. */
export async function findStaff(db: TenantClient, rt: SessionRuntime, phone: string | null): Promise<StaffActor | null> {
    if (!phone) return null;
    const rows = await db.staff.findMany({ where: { businessId: { in: rt.businesses.map((b) => b.id) } } });
    const mine = rows.filter((s) => samePhone(s.phone, phone));
    if (!mine.length) return null;
    const businesses = new Map<string, boolean>();
    for (const s of mine) businesses.set(s.businessId, (businesses.get(s.businessId) ?? false) || s.canVerifyPayments);
    return { label: `staff:${phoneDigits(phone)}`, businesses };
}

/** The number's owner, typing in "message yourself": full rights on every business of the session. */
export function ownerActor(rt: SessionRuntime): StaffActor {
    return { label: "owner:self-chat", businesses: new Map(rt.businesses.map((b) => [b.id, true])) };
}

/** Send a message to a customer and keep it in the tenant's chat copy. */
export async function notifyCustomer(
    port: WaPort,
    db: TenantClient,
    businessId: string,
    customer: { id: string; waJid: string },
    text: string
): Promise<void> {
    const waMessageId = await port.sendText(customer.waJid, text);
    const conversationId = await latestConversation(db, businessId, customer.id, port.sessionId);
    await logMessage(db, conversationId, { direction: "OUT", sender: "BOT", body: text, waMessageId });
}

/** Handle a staff command. Returns the reply for the staff member, or null if `text` isn't a command. */
export async function runStaffCommand(port: WaPort, db: TenantClient, rt: SessionRuntime, actor: StaffActor, text: string): Promise<string | null> {
    const cmd = parseStaffCommand(text);
    if (!cmd) return null;
    const refs = rt.businesses.filter((b) => actor.businesses.has(b.id));

    if (cmd.kind === "help") {
        return "Staff commands:\n• *OK BK-XXXXX*: payment checked / approve, confirms the booking\n• *NO BK-XXXXX reason*: reject the payment or cancel the booking\n• *TODAY*: today's bookings";
    }
    if (cmd.kind === "today") return todayList(db, rt, refs);

    const booking = await db.booking.findUnique({
        where: { bookingCode: cmd.code },
        include: { facility: true, customer: true, payments: { where: { status: "PENDING" }, orderBy: { submittedAt: "desc" } } },
    });
    const ref = booking && refs.find((b) => b.id === booking.businessId);
    if (!booking || !ref) return `Booking ${cmd.code} not found.`;
    if (!actor.businesses.get(ref.id)) return `You don't have permission to confirm or reject payments for ${ref.name}.`;

    const biz = await loadBusiness(db, ref);
    const vars = bookingVars(rt, biz, booking, booking.facility.name, booking.customer.name);
    const pending = booking.payments[0];

    try {
        if (cmd.kind === "ok") {
            if (pending) {
                const r = await verifyPayment(db, pending.id, { verifiedBy: actor.label });
                await notifyCustomer(port, db, ref.id, booking.customer, renderTemplate(biz.template("BOOKING_CONFIRMED"), vars));
                return `✅ ${booking.bookingCode} confirmed (${r.paymentStatus === "PAID" ? "paid" : "partly paid"}): ${customerLabel(booking.customer)}, ${vars.facility} ${vars.date} ${vars.time}.`;
            }
            if (booking.status === "PENDING") {
                await confirmBooking(db, booking.id, { actor: actor.label });
                await notifyCustomer(port, db, ref.id, booking.customer, renderTemplate(biz.template("BOOKING_CONFIRMED"), vars));
                return `✅ ${booking.bookingCode} confirmed (to be paid at the venue): ${customerLabel(booking.customer)}, ${vars.facility} ${vars.date} ${vars.time}.`;
            }
            return `${booking.bookingCode} is already ${booking.status.toLowerCase()}.`;
        }

        // NO
        if (pending) {
            await rejectPayment(db, pending.id, { verifiedBy: actor.label, reason: cmd.reason });
            const msg = renderTemplate(biz.template("PAYMENT_REJECTED"), vars) + (cmd.reason ? `\nReason: ${cmd.reason}` : "");
            await notifyCustomer(port, db, ref.id, booking.customer, msg);
            return `❌ Payment for ${booking.bookingCode} rejected. ${booking.status === "PENDING" ? "The customer can send a new proof; the hold was extended." : ""}`.trim();
        }
        if (booking.status === "PENDING" || booking.status === "CONFIRMED") {
            await cancelBooking(db, booking.id, { reason: cmd.reason ?? "Cancelled by staff", actor: actor.label });
            const msg = renderTemplate(biz.template("BOOKING_CANCELLED"), vars) + (cmd.reason ? `\nReason: ${cmd.reason}` : "");
            await notifyCustomer(port, db, ref.id, booking.customer, msg);
            return `❌ ${booking.bookingCode} cancelled; the slots are free again.`;
        }
        return `${booking.bookingCode} is already ${booking.status.toLowerCase()}.`;
    } catch (e) {
        if (e instanceof BookingError) return `${booking.bookingCode}: ${e.message}`;
        throw e;
    }
}

async function todayList(db: TenantClient, rt: SessionRuntime, refs: BusinessRef[]): Promise<string> {
    const tz = rt.tenant.timezone;
    const today = localParts(new Date(), tz).date;
    const list = await db.booking.findMany({
        where: {
            businessId: { in: refs.map((b) => b.id) },
            status: { in: ["PENDING", "CONFIRMED", "COMPLETED"] },
            startsAt: { gte: zonedToUtc(today, 0, tz), lt: zonedToUtc(addDays(today, 1), 0, tz) },
        },
        orderBy: { startsAt: "asc" },
        include: { facility: true, customer: true },
        take: 50,
    });
    if (!list.length) return "No bookings today.";
    const multi = refs.length > 1;
    const lines = list.map((b) => {
        const biz = multi ? `${refs.find((r) => r.id === b.businessId)?.name} · ` : "";
        const pay = b.paymentStatus === "PAID" ? "paid" : b.paymentStatus === "PARTIAL" ? "part paid" : "unpaid";
        return `${formatRange(b.startsAt, b.endsAt, tz)} ${biz}${b.facility.name} · *${b.bookingCode}* · ${customerLabel(b.customer)} · ${b.status === "PENDING" ? "pending" : pay} · ${formatMoney(Number(b.totalAmount), rt.tenant.currency)}`;
    });
    return `Today's bookings:\n${lines.join("\n")}`;
}

/** Send alerts to the staff of a business who want booking notifications (falls back to every staff member). */
export async function sendStaffAlerts(port: WaPort, staff: { phone: string; notifyOnBooking: boolean }[], alerts: Alert[]): Promise<void> {
    if (!alerts.length) return;
    const targets = staff.filter((s) => s.notifyOnBooking);
    const recipients = [...new Set((targets.length ? targets : staff).map((s) => phoneDigits(s.phone)).filter((d) => d.length >= 8))];
    for (const digits of recipients) {
        const jid = `${digits}@s.whatsapp.net`;
        for (const a of alerts) {
            if (a.image) await port.sendImage(jid, a.image.buffer, a.text, a.image.mimetype);
            else await port.sendText(jid, a.text);
        }
    }
}
