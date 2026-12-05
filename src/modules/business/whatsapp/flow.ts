import fs from "fs/promises";
import path from "path";
import type { WAMessage } from "@whiskeysockets/baileys";
import type { Customer } from "@/generated/business-tenant";
import type { TenantClient } from "../db/clients";
import { BookingError, cancelBooking, extendHold, holdSlots, recordPayment } from "../booking/engine";
import { addDays, localParts, zonedToUtc } from "../booking/time";
import type { Conv, ConvContext, ConvState } from "./conversation";
import { findBookingCode, formatDate, formatLocalDate, formatMoney, formatRange, normalizeCommand, parseDateInput, parseSelection, renderTemplate } from "./format";
import type { Incoming } from "./message";
import type { WaPort } from "./port";
import { paymentInstructions, type LoadedBusiness, type SessionRuntime } from "./runtime";

/*
 * Customer side of the WhatsApp booking flow (plan §8), with numbered text menus:
 *   menu → 1 Book → court → day → slot(s) (held) → 1 Confirm → payment instructions
 *   → screenshot (payment PENDING, staff alerted) or "cash" (staff asked to approve)
 *   anytime: menu, book, my bookings, cancel BK-XXXXX, help, agent
 * Button / list replies carry the same ids, so interactive menus can be added without changing this.
 */

export interface Alert {
    text: string;
    image?: { buffer: Buffer; mimetype: string };
}

export interface Turn {
    port: WaPort;
    db: TenantClient;
    rt: SessionRuntime;
    biz: LoadedBusiness;
    customer: Customer;
    conv: Conv;
    inc: Incoming;
    raw: WAMessage;
    now: Date;
    /** Just routed here by entry code or venue choice: greet instead of reading the text as an answer. */
    fresh: boolean;
    inMessageId: string;
    out: string[];
    alerts: Alert[];
}

const GREETINGS = new Set(["hi", "hello", "hey", "salam", "assalam o alaikum", "assalamualaikum", "aoa", "start", "menu", "main menu", "hola"]);
const HANDOFF_WORDS = new Set(["agent", "human", "person", "talk to us", "talk to someone", "support", "call me", "operator"]);
const YES = new Set(["1", "yes", "y", "confirm", "ok", "okay", "haan", "han", "ji"]);
const NO = new Set(["2", "no", "n", "cancel", "nahi"]);
const PROOF_MAX_BYTES = 10 * 1024 * 1024;

// ───────────── shared helpers ─────────────

export function bookingVars(
    rt: SessionRuntime,
    biz: LoadedBusiness,
    b: { bookingCode: string; startsAt: Date; endsAt: Date; totalAmount: unknown; discountAmount?: unknown },
    facilityName: string,
    customerName?: string | null
) {
    const tz = rt.tenant.timezone;
    const due = Number(b.totalAmount) - Number(b.discountAmount ?? 0);
    return {
        business: biz.name,
        customer: customerName ?? "",
        code: b.bookingCode,
        facility: facilityName,
        date: formatDate(b.startsAt, tz),
        time: formatRange(b.startsAt, b.endsAt, tz),
        amount: due.toLocaleString("en-US", { maximumFractionDigits: 2 }),
        currency: rt.tenant.currency,
        holdMin: biz.settings.holdTimeoutMin,
        paymentInstructions: paymentInstructions(biz, due, rt.tenant.currency),
    };
}

export function customerLabel(c: { name: string | null; phone: string | null; waJid: string }) {
    const phone = c.phone ? `+${c.phone}` : c.waJid.split("@")[0];
    return c.name ? `${c.name} (${phone})` : phone;
}

const say = (t: Turn, text: string): void => {
    t.out.push(text);
};
const setState = (t: Turn, state: ConvState, context: ConvContext = {}) => {
    t.conv.state = state;
    t.conv.context = context;
};
const tz = (t: Turn) => t.rt.tenant.timezone;
const money = (t: Turn, n: unknown) => formatMoney(Number(n), t.rt.tenant.currency);
const facilityName = (t: Turn, id: string) => t.biz.facilities.find((f) => f.id === id)?.name ?? "Court";
const alertStaff = (t: Turn, text: string, image?: Alert["image"]): void => {
    t.alerts.push({ text, image });
};

function loadBooking(t: Turn, id: string) {
    return t.db.booking.findFirst({ where: { id, businessId: t.biz.id, customerId: t.customer.id }, include: { facility: true, slots: true } });
}

// ───────────── entry point ─────────────

export async function customerTurn(t: Turn): Promise<void> {
    if (t.customer.isBlocked) return; // message is stored, no reply
    const cmd = normalizeCommand(t.inc.text);

    if (t.fresh) return welcome(t);

    if (t.conv.state === "HUMAN_HANDOFF") {
        if (cmd === "menu" || cmd === "bot" || cmd === "start") return welcome(t);
        return; // a person is handling this chat
    }

    if (t.inc.media && (await handleProof(t))) return;

    if (GREETINGS.has(cmd)) return welcome(t);
    if (cmd === "book" || cmd === "booking" || cmd === "book a slot" || cmd === "new booking") return startBooking(t);
    if (cmd === "my bookings" || cmd === "bookings" || cmd === "my booking" || cmd === "status") return myBookings(t);
    if (cmd === "help") return help(t);
    if (HANDOFF_WORDS.has(cmd)) return handoff(t);
    const code = findBookingCode(t.inc.text);
    if (code && /^cancel\b/.test(cmd)) return cancelByCode(t, code);

    switch (t.conv.state) {
        case "CHOOSING_FACILITY":
            return onFacility(t, cmd);
        case "CHOOSING_DATE":
            return onDate(t, cmd);
        case "CHOOSING_SLOT":
            return onSlot(t, cmd);
        case "CONFIRMING":
            return onConfirm(t, cmd);
        case "AWAITING_PAYMENT":
            return onAwaitingPayment(t, cmd);
        default:
            if (cmd === "1") return startBooking(t);
            if (cmd === "2") return myBookings(t);
            if (cmd === "3") return handoff(t);
            return welcome(t);
    }
}

// ───────────── menus ─────────────

function welcome(t: Turn) {
    setState(t, "IDLE");
    const greeting = renderTemplate(t.biz.template("WELCOME"), { business: t.biz.name, customer: t.customer.name ?? "" });
    say(t, `${greeting}\n\n1. Book a slot\n2. My bookings\n3. Talk to us\n\nReply with a number.`);
}

function help(t: Turn) {
    say(
        t,
        "You can type:\n• *book*: reserve a slot\n• *my bookings*: your upcoming bookings\n• *cancel BK-XXXXX*: cancel a booking\n• *agent*: talk to a person\n• *menu*: start over"
    );
}

function handoff(t: Turn) {
    setState(t, "HUMAN_HANDOFF");
    say(t, renderTemplate(t.biz.template("HUMAN_HANDOFF"), { business: t.biz.name }));
    alertStaff(t, `🙋 ${customerLabel(t.customer)} wants to talk to someone at *${t.biz.name}*.\nReply to them from the business WhatsApp number.`);
}

function startBooking(t: Turn) {
    const list = t.biz.facilities;
    if (!list.length) {
        setState(t, "IDLE");
        return say(t, "Sorry, no courts are open for booking right now.");
    }
    if (list.length === 1) return askDate(t, list[0].id);
    setState(t, "CHOOSING_FACILITY");
    const lines = list.map((f, i) => `${i + 1}. ${f.name} (${f.sport.charAt(0) + f.sport.slice(1).toLowerCase()}${f.isIndoor ? ", indoor" : ""})`);
    say(t, `Which court / ground?\n${lines.join("\n")}\n\nReply with a number.`);
}

function onFacility(t: Turn, cmd: string) {
    if (cmd === "back" || cmd === "cancel") return welcome(t);
    const sel = parseSelection(cmd, t.biz.facilities.length);
    if (!sel || sel.length !== 1) return say(t, `Please reply with a number from 1 to ${t.biz.facilities.length}.`);
    return askDate(t, t.biz.facilities[sel[0] - 1].id);
}

function bookingWindow(t: Turn) {
    const today = localParts(t.now, tz(t)).date;
    return { today, last: addDays(today, t.biz.settings.maxAdvanceDays - 1) };
}

function askDate(t: Turn, facilityId: string) {
    const { today, last } = bookingWindow(t);
    setState(t, "CHOOSING_DATE", { facilityId });
    const tomorrow = addDays(today, 1);
    const options = [`1. Today (${formatLocalDate(today)})`];
    if (tomorrow <= last) options.push(`2. Tomorrow (${formatLocalDate(tomorrow)})`);
    const other = tomorrow < last ? `\n\nOr type a date like ${Number(last.slice(8))}/${Number(last.slice(5, 7))} (up to ${formatLocalDate(last)}).` : "";
    say(t, `*${facilityName(t, facilityId)}*: which day?\n${options.join("\n")}${other}`);
}

async function onDate(t: Turn, cmd: string) {
    const facilityId = t.conv.context.facilityId;
    if (!facilityId) return startBooking(t);
    if (cmd === "back") return t.biz.facilities.length > 1 ? startBooking(t) : welcome(t);
    if (cmd === "cancel") return welcome(t);
    const { today, last } = bookingWindow(t);
    const date = cmd === "1" ? today : cmd === "2" ? addDays(today, 1) : parseDateInput(cmd, today);
    if (!date) return say(t, "Please reply 1 for today, 2 for tomorrow, or type a date like 12/12.");
    if (date < today || date > last) return say(t, `We take bookings from today until ${formatLocalDate(last)}. Please choose another day.`);
    return showSlots(t, facilityId, date, 0);
}

const PAGE = 10;

async function showSlots(t: Turn, facilityId: string, date: string, page: number) {
    const earliest = new Date(t.now.getTime() + t.biz.settings.minAdvanceMin * 60_000);
    const dayStart = zonedToUtc(date, 0, tz(t));
    const slots = await t.db.slot.findMany({
        where: {
            businessId: t.biz.id,
            facilityId,
            status: "AVAILABLE",
            startsAt: { gte: dayStart > earliest ? dayStart : earliest, lt: zonedToUtc(addDays(date, 1), 0, tz(t)) },
        },
        orderBy: { startsAt: "asc" },
        select: { id: true, startsAt: true, endsAt: true, price: true },
    });
    const name = facilityName(t, facilityId);
    if (!slots.length) {
        setState(t, "CHOOSING_DATE", { facilityId });
        return say(t, `No free slots at *${name}* on ${formatLocalDate(date)}. Type another date, or *back*.`);
    }
    const shown = slots.slice(page * PAGE, page * PAGE + PAGE);
    if (!shown.length) return say(t, "There are no later slots that day. Reply a number from the list, or *back* to pick another day.");

    const max = t.biz.settings.maxSlotsPerBooking;
    const lines = shown.map((s, i) => `${i + 1}. ${formatRange(s.startsAt, s.endsAt, tz(t))} · ${money(t, s.price)}`);
    const more = slots.length > (page + 1) * PAGE ? "\n*more*: later times" : "";
    const range = max > 1 ? `, or a range like 1-2 for a longer game (up to ${max} slots)` : "";
    setState(t, "CHOOSING_SLOT", { facilityId, date, page, offered: shown.map((s) => s.id) });
    say(t, `Free slots at *${name}* on ${formatLocalDate(date)}:\n${lines.join("\n")}\n\nReply a number${range}.${more}\n*back*: another day`);
}

async function onSlot(t: Turn, cmd: string) {
    const { facilityId, date, page = 0, offered = [] } = t.conv.context;
    if (!facilityId || !date) return startBooking(t);
    if (cmd === "more" || cmd === "next") return showSlots(t, facilityId, date, page + 1);
    if (cmd === "back") return askDate(t, facilityId);
    if (cmd === "cancel") return welcome(t);

    const sel = parseSelection(cmd, offered.length);
    if (!sel) return say(t, "Please reply with a number from the list (for example 1, or 1-2).");
    const max = t.biz.settings.maxSlotsPerBooking;
    if (sel.length > max) return say(t, `You can book up to ${max} slot${max === 1 ? "" : "s"} at once.`);

    try {
        const booking = await holdSlots(t.db, {
            businessId: t.biz.id,
            customerId: t.customer.id,
            slotIds: sel.map((n) => offered[n - 1]),
            source: "WHATSAPP",
            actor: `customer:${t.customer.phone ?? t.customer.waJid}`,
            now: t.now,
        });
        setState(t, "CONFIRMING", { bookingId: booking.id });
        const mins = Math.round((booking.heldUntil.getTime() - t.now.getTime()) / 60_000);
        say(
            t,
            `*${facilityName(t, booking.facilityId)}* · ${formatDate(booking.startsAt, tz(t))} ${formatRange(booking.startsAt, booking.endsAt, tz(t))}\n` +
                `Total: ${money(t, booking.totalAmount)}\n\nHeld for you for ${mins} minutes.\n1. Confirm\n2. Cancel`
        );
    } catch (e) {
        if (!(e instanceof BookingError)) throw e;
        say(t, e.code === "UNAVAILABLE" ? `Sorry, ${e.message.replace(/^Sorry, /, "")}. Here are the free slots now:` : e.message);
        if (e.code === "UNAVAILABLE") await showSlots(t, facilityId, date, 0);
    }
}

// ───────────── confirm & pay ─────────────

async function heldBooking(t: Turn) {
    const id = t.conv.context.bookingId;
    const b = id ? await loadBooking(t, id) : null;
    if (b && b.status === "PENDING" && b.slots.length && b.slots.every((s) => s.status === "HELD")) return b;
    setState(t, "IDLE");
    say(t, "That hold has ended and the slots were released. Reply *book* to start again.");
    return null;
}

async function onConfirm(t: Turn, cmd: string) {
    if (!YES.has(cmd) && !NO.has(cmd)) return say(t, "Reply 1 to confirm or 2 to cancel.");
    const b = await heldBooking(t);
    if (!b) return;
    if (NO.has(cmd)) return cancelHeld(t, b.id);

    const onlyCash = t.biz.paymentMethods.length > 0 && t.biz.paymentMethods.every((p) => p.method === "CASH");
    if (onlyCash) return cashRequest(t, b.id);

    setState(t, "AWAITING_PAYMENT", { bookingId: b.id });
    const vars = bookingVars(t.rt, t.biz, b, b.facility.name, t.customer.name);
    const heldUntil = Math.min(...b.slots.map((s) => s.heldUntil?.getTime() ?? t.now.getTime()));
    vars.holdMin = Math.max(1, Math.round((heldUntil - t.now.getTime()) / 60_000));
    const cash = t.biz.acceptsCash ? "\n\nPaying at the venue instead? Reply *cash*." : "";
    say(t, `${renderTemplate(t.biz.template("SLOT_HELD"), vars)}\n\nBooking code: *${b.bookingCode}*${cash}`);
}

async function onAwaitingPayment(t: Turn, cmd: string) {
    const b = await heldBooking(t);
    if (!b) return;
    if (cmd === "cancel" || cmd === "2") return cancelHeld(t, b.id);
    if (t.biz.acceptsCash && (cmd === "cash" || cmd === "pay at venue")) return cashRequest(t, b.id);
    const cash = t.biz.acceptsCash ? " Paying at the venue? Reply *cash*." : "";
    say(t, `Please send a screenshot of your payment for *${b.bookingCode}*, or reply *cancel*.${cash}`);
}

async function cancelHeld(t: Turn, bookingId: string) {
    await cancelBooking(t.db, bookingId, { reason: "Cancelled by customer", actor: `customer:${t.customer.phone ?? t.customer.waJid}` });
    setState(t, "IDLE");
    say(t, "Cancelled, the slots are free again. Reply *book* to start over.");
}

async function cashRequest(t: Turn, bookingId: string) {
    const b = await loadBooking(t, bookingId);
    if (!b) return welcome(t);
    try {
        await extendHold(t.db, bookingId, Math.max(t.biz.settings.holdTimeoutMin, 60), t.now);
    } catch (e) {
        if (!(e instanceof BookingError)) throw e;
        setState(t, "IDLE");
        return say(t, "That hold has ended and the slots were released. Reply *book* to start again.");
    }
    setState(t, "IDLE");
    const v = bookingVars(t.rt, t.biz, b, b.facility.name);
    say(t, `Thanks! We've asked ${t.biz.name} to confirm booking *${b.bookingCode}* (pay at the venue). You'll get a message here once it's confirmed.`);
    alertStaff(
        t,
        `💵 Pay-at-venue request *${b.bookingCode}*\n${customerLabel(t.customer)}\n${v.facility} · ${v.date} ${v.time}\nAmount: ${money(t, Number(b.totalAmount) - Number(b.discountAmount))}\n\n` +
            `Reply *OK ${b.bookingCode}* to confirm or *NO ${b.bookingCode}* to decline.`
    );
}

/** A photo / document: payment proof for the booking being paid, else the customer's latest unpaid booking. */
async function handleProof(t: Turn): Promise<boolean> {
    const fromContext = t.conv.context.bookingId ? await loadBooking(t, t.conv.context.bookingId) : null;
    const candidate =
        fromContext && (fromContext.status === "PENDING" || (fromContext.status === "CONFIRMED" && fromContext.paymentStatus !== "PAID"))
            ? fromContext
            : await t.db.booking.findFirst({
                  where: {
                      businessId: t.biz.id,
                      customerId: t.customer.id,
                      OR: [{ status: "PENDING", slots: { some: { status: "HELD" } } }, { status: "CONFIRMED", paymentStatus: { in: ["UNPAID", "PARTIAL"] } }],
                      endsAt: { gt: t.now },
                  },
                  orderBy: { createdAt: "desc" },
                  include: { facility: true, slots: true },
              });
    if (!candidate) return false;

    const verified = await t.db.payment.aggregate({ where: { bookingId: candidate.id, status: "VERIFIED" }, _sum: { amount: true } });
    const due = Number(candidate.totalAmount) - Number(candidate.discountAmount) - Number(verified._sum.amount ?? 0);
    if (due <= 0) {
        say(t, `Booking *${candidate.bookingCode}* is already paid. Thank you!`);
        return true;
    }

    const media = t.inc.media!;
    const buffer = media.size && media.size > PROOF_MAX_BYTES ? null : await t.port.downloadMedia(t.raw).catch(() => null);
    if (!buffer || buffer.length > PROOF_MAX_BYTES) {
        say(t, "Sorry, I couldn't open that file. Please send the payment screenshot again as a photo (max 10 MB).");
        return true;
    }
    const mediaPath = await saveProof(t.rt.tenant.slug, candidate.bookingCode, buffer, media.mimetype);

    const nonCash = t.biz.paymentMethods.filter((p) => p.method !== "CASH");
    try {
        await recordPayment(t.db, candidate.id, {
            amount: due,
            method: nonCash.length === 1 ? nonCash[0].method : "OTHER",
            reference: t.inc.text ? t.inc.text.slice(0, 120) : undefined,
            proofMediaPath: mediaPath,
            now: t.now,
        });
    } catch (e) {
        if (!(e instanceof BookingError)) throw e;
        setState(t, "IDLE");
        say(t, `The hold for *${candidate.bookingCode}* has ended, so this payment couldn't be attached. Please reply *agent* if you already paid, or *book* to start again.`);
        return true;
    }
    await t.db.chatMessage.update({ where: { id: t.inMessageId }, data: { mediaPath } });

    setState(t, "IDLE");
    const v = bookingVars(t.rt, t.biz, candidate, candidate.facility.name, t.customer.name);
    say(t, renderTemplate(t.biz.template("PAYMENT_RECEIVED"), v));
    alertStaff(
        t,
        `💰 Payment proof for *${candidate.bookingCode}*\n${customerLabel(t.customer)}\n${v.facility} · ${v.date} ${v.time}\nAmount: ${money(t, due)}` +
            `${t.inc.text ? `\nNote: ${t.inc.text.slice(0, 200)}` : ""}\n\nReply *OK ${candidate.bookingCode}* to confirm or *NO ${candidate.bookingCode} reason* to reject.`,
        { buffer, mimetype: media.mimetype || "image/jpeg" }
    );
    return true;
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };

/** Payment proofs live outside the public media folder: data/business/<tenant>/proofs/. Returns the relative path. */
async function saveProof(tenantSlug: string, code: string, buffer: Buffer, mimetype?: string): Promise<string> {
    const rel = path.join(tenantSlug, "proofs", `${code}-${Date.now()}.${EXT[mimetype ?? ""] ?? "bin"}`);
    const abs = path.join(businessMediaRoot(), rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, buffer);
    return rel;
}

export function businessMediaRoot(): string {
    return path.resolve(process.env.BUSINESS_MEDIA_DIR || path.join(process.cwd(), "data", "business"));
}

// ───────────── my bookings / cancel ─────────────

async function myBookings(t: Turn) {
    const list = await t.db.booking.findMany({
        where: { businessId: t.biz.id, customerId: t.customer.id, status: { in: ["PENDING", "CONFIRMED"] }, endsAt: { gt: t.now } },
        orderBy: { startsAt: "asc" },
        take: 10,
        include: { facility: true, payments: { where: { status: "PENDING" }, select: { id: true } } },
    });
    if (!list.length) return say(t, "You have no upcoming bookings. Reply *book* to make one.");
    const lines = list.map((b) => {
        const status = b.status === "CONFIRMED" ? "✅ confirmed" : b.payments.length ? "⏳ payment being checked" : "⌛ waiting for payment";
        return `*${b.bookingCode}* · ${b.facility.name} · ${formatDate(b.startsAt, tz(t))} ${formatRange(b.startsAt, b.endsAt, tz(t))} · ${status}`;
    });
    say(t, `Your upcoming bookings:\n${lines.join("\n")}\n\nTo cancel, reply *cancel BK-XXXXX*.`);
}

async function cancelByCode(t: Turn, code: string) {
    const b = await t.db.booking.findFirst({ where: { bookingCode: code, businessId: t.biz.id, customerId: t.customer.id }, include: { facility: true } });
    if (!b) return say(t, `I couldn't find booking ${code}. Reply *my bookings* to see yours.`);
    const v = bookingVars(t.rt, t.biz, b, b.facility.name, t.customer.name);
    if (b.status === "PENDING") {
        await cancelBooking(t.db, b.id, { reason: "Cancelled by customer", actor: `customer:${t.customer.phone ?? t.customer.waJid}` });
        if (t.conv.context.bookingId === b.id) setState(t, "IDLE");
        return say(t, renderTemplate(t.biz.template("BOOKING_CANCELLED"), v));
    }
    if (b.status === "CONFIRMED") {
        say(t, `We've sent your cancellation request for *${code}* to ${t.biz.name}. They'll get back to you here.`);
        return alertStaff(t, `❌ Cancellation request *${code}*\n${customerLabel(t.customer)}\n${v.facility} · ${v.date} ${v.time}\n\nReply *NO ${code} reason* to cancel it.`);
    }
    say(t, `Booking ${code} is already ${b.status.toLowerCase()}.`);
}
