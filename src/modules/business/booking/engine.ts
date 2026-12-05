import crypto from "crypto";
import { Prisma } from "@/generated/business-tenant";
import type { TenantClient } from "../db/clients";
import { checkConsecutive, generateSlots, windowEnd } from "./slots";

/*
 * Booking engine (docs/BUSINESS_AUTOMATION_PLAN.md §4, §7, phase 4).
 *
 * Lifecycle:
 *   holdSlots      → booking PENDING, slots HELD until now + holdTimeoutMin
 *   recordPayment  → payment PENDING (a held booking with a pending payment never expires)
 *   verifyPayment  → payment VERIFIED, booking paid/partly paid, confirmed if it was PENDING
 *   rejectPayment  → payment REJECTED, hold extended so the customer can send it again
 *   confirmBooking → booking CONFIRMED, slots BOOKED, reminder queued
 *   cancelBooking  → booking CANCELLED, slots AVAILABLE again
 *   releaseExpiredHolds (every minute) → booking EXPIRED, slots AVAILABLE, customer notice queued
 *   syncBusinessSlots   (hourly)       → creates missing slots for the booking window, removes past free ones
 *   completePastBookings (hourly)      → CONFIRMED bookings that ended → COMPLETED
 *
 * Every function that changes slots or a booking runs in one transaction and locks the rows first
 * (SELECT … FOR UPDATE, always booking before slots, slots ordered by id), so two customers can't take
 * the same slot and the expiry job can't race a payment.
 * Sending the queued WhatsApp notifications is phase 5.
 */

export class BookingError extends Error {
    constructor(message: string, public code: "NOT_FOUND" | "UNAVAILABLE" | "INVALID" | "STATE" = "INVALID") {
        super(message);
    }
}

type Tx = Prisma.TransactionClient;
const TX = { maxWait: 10_000, timeout: 20_000 } as const;
const MIN = 60_000;

interface LockedSlot {
    id: string;
    businessId: string;
    facilityId: string;
    startsAt: Date;
    endsAt: Date;
    price: Prisma.Decimal;
    status: "AVAILABLE" | "HELD" | "BOOKED" | "BLOCKED";
    bookingId: string | null;
    heldUntil: Date | null;
}

interface LockedBooking {
    id: string;
    businessId: string;
    customerId: string;
    status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED" | "NO_SHOW" | "EXPIRED";
    startsAt: Date;
    totalAmount: Prisma.Decimal;
    discountAmount: Prisma.Decimal;
}

function lockSlotsById(tx: Tx, ids: string[]) {
    return tx.$queryRaw<LockedSlot[]>`
        SELECT id, businessId, facilityId, startsAt, endsAt, price, status, bookingId, heldUntil
        FROM slots WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
}

function lockSlotsOfBooking(tx: Tx, bookingId: string) {
    return tx.$queryRaw<LockedSlot[]>`
        SELECT id, businessId, facilityId, startsAt, endsAt, price, status, bookingId, heldUntil
        FROM slots WHERE bookingId = ${bookingId} ORDER BY id FOR UPDATE`;
}

async function lockBooking(tx: Tx, bookingId: string, businessId?: string): Promise<LockedBooking> {
    const rows = await tx.$queryRaw<LockedBooking[]>`
        SELECT id, businessId, customerId, status, startsAt, totalAmount, discountAmount
        FROM bookings WHERE id = ${bookingId} FOR UPDATE`;
    const b = rows[0];
    if (!b || (businessId && b.businessId !== businessId)) throw new BookingError("Booking not found", "NOT_FOUND");
    return b;
}

async function settings(db: Tx | TenantClient, businessId: string) {
    const s = await db.slotSettings.findUnique({ where: { businessId } });
    if (!s) throw new BookingError("Business has no slot settings", "STATE");
    return s;
}

function audit(tx: Tx, businessId: string, actor: string, action: string, entityId: string, data?: Prisma.InputJsonValue) {
    return tx.auditLog.create({ data: { businessId, actor, action, entity: "booking", entityId, data } });
}

// ───────────── booking codes ─────────────

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L

/** "BK-7F3KQ": short, unambiguous, typed by customers ("cancel BK-7F3KQ"). */
export function newBookingCode(): string {
    let s = "";
    for (const byte of crypto.randomBytes(5)) s += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    return `BK-${s}`;
}

function isUniqueViolation(e: unknown, field: string): boolean {
    return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && JSON.stringify(e.meta ?? {}).includes(field);
}

// ───────────── slots ─────────────

/**
 * Bring a business's slots up to date: create the missing ones from now to the end of the booking
 * window, block free slots that fall in a blackout, and delete free slots that are already past.
 * Existing slots keep their price and status (a pricing change applies to slots created afterwards).
 */
export async function syncBusinessSlots(db: TenantClient, businessId: string, timeZone: string, now = new Date()) {
    const s = await db.slotSettings.findUnique({ where: { businessId } });
    if (!s) return { created: 0, blocked: 0, removed: 0 };
    const end = windowEnd(now, timeZone, s.maxAdvanceDays);

    const [facilities, hours, rules, blackouts] = await Promise.all([
        db.facility.findMany({ where: { businessId, isActive: true }, select: { id: true } }),
        db.operatingHours.findMany({ where: { businessId } }),
        db.pricingRule.findMany({ where: { businessId, isActive: true } }),
        db.blackoutDate.findMany({ where: { businessId, endsAt: { gt: now }, startsAt: { lt: end } } }),
    ]);

    const specs = generateSlots({
        timeZone,
        facilities,
        hours,
        rules: rules.map((r) => ({ ...r, pricePerSlot: Number(r.pricePerSlot) })),
        blackouts,
        slotDurationMin: s.slotDurationMin,
        bufferMin: s.bufferMin,
        maxAdvanceDays: s.maxAdvanceDays,
        now,
    });

    let created = 0;
    for (let i = 0; i < specs.length; i += 1000) {
        const r = await db.slot.createMany({
            data: specs.slice(i, i + 1000).map((x) => ({ ...x, businessId })),
            skipDuplicates: true, // unique (facilityId, startsAt)
        });
        created += r.count;
    }

    let blocked = 0;
    for (const b of blackouts) {
        const r = await db.slot.updateMany({
            where: {
                businessId,
                status: "AVAILABLE",
                startsAt: { lt: b.endsAt },
                endsAt: { gt: b.startsAt },
                ...(b.facilityId ? { facilityId: b.facilityId } : {}),
            },
            data: { status: "BLOCKED" },
        });
        blocked += r.count;
    }

    const removed = (
        await db.slot.deleteMany({ where: { businessId, startsAt: { lt: now }, status: { in: ["AVAILABLE", "BLOCKED"] }, bookingId: null } })
    ).count;

    return { created, blocked, removed };
}

/** Slots of a business in [from, to), optionally for one facility, in time order. */
export function listSlots(db: TenantClient, businessId: string, from: Date, to: Date, facilityId?: string) {
    return db.slot.findMany({
        where: { businessId, startsAt: { gte: from, lt: to }, ...(facilityId ? { facilityId } : {}) },
        orderBy: [{ facilityId: "asc" }, { startsAt: "asc" }],
        select: { id: true, facilityId: true, startsAt: true, endsAt: true, price: true, status: true, bookingId: true, heldUntil: true },
    });
}

// ───────────── customers ─────────────

/** Find or create the business's customer for a WhatsApp id. */
export async function upsertCustomer(db: TenantClient, businessId: string, waJid: string, data: { name?: string; phone?: string } = {}) {
    return db.customer.upsert({
        where: { businessId_waJid: { businessId, waJid } },
        create: { businessId, waJid, name: data.name, phone: data.phone, lastSeenAt: new Date() },
        update: { lastSeenAt: new Date(), ...(data.name ? { name: data.name } : {}) },
    });
}

// ───────────── hold → booking ─────────────

export interface HoldInput {
    businessId: string;
    customerId: string;
    slotIds: string[];
    source?: "WHATSAPP" | "DASHBOARD" | "WALK_IN";
    players?: number;
    notes?: string;
    actor?: string;
    now?: Date;
}

/**
 * Hold one or more back-to-back slots for a customer: creates a PENDING booking and marks the slots HELD.
 * Throws BookingError("UNAVAILABLE") when any slot is already taken.
 */
export async function holdSlots(db: TenantClient, input: HoldInput) {
    const ids = [...new Set(input.slotIds)];
    if (!ids.length) throw new BookingError("No slots selected");

    for (let attempt = 0; ; attempt++) {
        try {
            return await db.$transaction(async (tx) => {
                const now = input.now ?? new Date();
                const s = await settings(tx, input.businessId);
                if (ids.length > s.maxSlotsPerBooking) throw new BookingError(`At most ${s.maxSlotsPerBooking} slots per booking`);

                const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
                if (!customer || customer.businessId !== input.businessId) throw new BookingError("Customer not found", "NOT_FOUND");
                if (customer.isBlocked) throw new BookingError("This customer is blocked from booking", "STATE");

                const slots = await lockSlotsById(tx, ids);
                if (slots.length !== ids.length || slots.some((x) => x.businessId !== input.businessId)) {
                    throw new BookingError("Slot not found", "NOT_FOUND");
                }
                if (slots.some((x) => x.status !== "AVAILABLE")) throw new BookingError("Sorry, that slot was just taken", "UNAVAILABLE");
                const notConsecutive = checkConsecutive(slots, s.bufferMin);
                if (notConsecutive) throw new BookingError(notConsecutive);

                const sorted = [...slots].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
                const first = sorted[0];
                const last = sorted[sorted.length - 1];
                if (first.startsAt.getTime() < now.getTime() + s.minAdvanceMin * MIN) {
                    throw new BookingError(s.minAdvanceMin ? `Book at least ${s.minAdvanceMin} minutes ahead` : "That slot has already started", "UNAVAILABLE");
                }

                const total = slots.reduce((sum, x) => sum.add(x.price), new Prisma.Decimal(0));
                const heldUntil = new Date(now.getTime() + s.holdTimeoutMin * MIN);
                const booking = await tx.booking.create({
                    data: {
                        businessId: input.businessId,
                        bookingCode: newBookingCode(),
                        customerId: input.customerId,
                        facilityId: first.facilityId,
                        startsAt: first.startsAt,
                        endsAt: last.endsAt,
                        slotCount: slots.length,
                        players: input.players,
                        notes: input.notes,
                        source: input.source ?? "WHATSAPP",
                        totalAmount: total,
                    },
                });
                await tx.slot.updateMany({ where: { id: { in: ids } }, data: { status: "HELD", bookingId: booking.id, heldUntil } });
                await audit(tx, input.businessId, input.actor ?? "BOT", "HOLD", booking.id, { slots: ids, heldUntil: heldUntil.toISOString() });
                return { ...booking, heldUntil };
            }, TX);
        } catch (e) {
            if (attempt < 3 && isUniqueViolation(e, "bookingCode")) continue; // rare code collision: new code
            throw e;
        }
    }
}

/** Mark a held (PENDING) booking CONFIRMED and its slots BOOKED; queues the reminder. */
export async function confirmBooking(db: TenantClient, bookingId: string, opts: { actor?: string; now?: Date } = {}) {
    return db.$transaction((tx) => confirmInTx(tx, bookingId, opts.actor ?? "SYSTEM", opts.now ?? new Date()), TX);
}

async function confirmInTx(tx: Tx, bookingId: string, actor: string, now: Date) {
    const b = await lockBooking(tx, bookingId);
    if (b.status === "CONFIRMED") return tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
    if (b.status !== "PENDING") throw new BookingError(`Booking is ${b.status}, it can't be confirmed`, "STATE");

    const slots = await lockSlotsOfBooking(tx, bookingId);
    if (!slots.length || slots.some((x) => x.status !== "HELD")) throw new BookingError("The hold on these slots has ended", "STATE");

    await tx.slot.updateMany({ where: { bookingId }, data: { status: "BOOKED", heldUntil: null } });
    const booking = await tx.booking.update({ where: { id: bookingId }, data: { status: "CONFIRMED" } });
    await tx.customer.update({ where: { id: b.customerId }, data: { totalBookings: { increment: 1 } } });

    const s = await settings(tx, b.businessId);
    const sendAt = new Date(b.startsAt.getTime() - s.reminderBeforeMin * MIN);
    if (s.reminderBeforeMin > 0 && sendAt > now) {
        await tx.notificationQueue.create({
            data: { businessId: b.businessId, bookingId, customerId: b.customerId, type: "REMINDER", sendAt },
        });
    }
    await audit(tx, b.businessId, actor, "CONFIRM", bookingId);
    return booking;
}

/** Cancel a PENDING or CONFIRMED booking; its slots become AVAILABLE again. */
export async function cancelBooking(db: TenantClient, bookingId: string, opts: { reason?: string; actor?: string } = {}) {
    return db.$transaction(async (tx) => {
        const b = await lockBooking(tx, bookingId);
        if (b.status === "CANCELLED") return tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
        if (b.status !== "PENDING" && b.status !== "CONFIRMED") throw new BookingError(`Booking is ${b.status}, it can't be cancelled`, "STATE");

        await lockSlotsOfBooking(tx, bookingId);
        await tx.slot.updateMany({ where: { bookingId }, data: { status: "AVAILABLE", bookingId: null, heldUntil: null } });
        await tx.notificationQueue.updateMany({ where: { bookingId, status: "PENDING" }, data: { status: "CANCELLED" } });
        const booking = await tx.booking.update({
            where: { id: bookingId },
            data: { status: "CANCELLED", cancelledReason: opts.reason?.slice(0, 255) },
        });
        await audit(tx, b.businessId, opts.actor ?? "SYSTEM", "CANCEL", bookingId, opts.reason ? { reason: opts.reason } : undefined);
        return booking;
    }, TX);
}

/**
 * Give a PENDING booking's hold more time (e.g. the customer asked to pay at the venue and staff
 * still have to approve). Returns the new heldUntil.
 */
export async function extendHold(db: TenantClient, bookingId: string, minutes: number, now = new Date()) {
    return db.$transaction(async (tx) => {
        const b = await lockBooking(tx, bookingId);
        if (b.status !== "PENDING") throw new BookingError(`Booking is ${b.status}`, "STATE");
        const slots = await lockSlotsOfBooking(tx, bookingId);
        if (!slots.length || slots.some((x) => x.status !== "HELD" || (x.heldUntil && x.heldUntil < now))) {
            throw new BookingError("The hold on these slots has expired", "STATE");
        }
        const heldUntil = new Date(Math.max(now.getTime() + minutes * MIN, ...slots.map((x) => x.heldUntil?.getTime() ?? 0)));
        await tx.slot.updateMany({ where: { bookingId }, data: { heldUntil } });
        return heldUntil;
    }, TX);
}

// ───────────── payments (manual verification, D3) ─────────────

export interface PaymentInput {
    amount: number | string;
    method: "CASH" | "BANK_TRANSFER" | "JAZZCASH" | "EASYPAISA" | "CARD" | "OTHER";
    reference?: string;
    proofMediaPath?: string;
    now?: Date;
}

/**
 * Record a payment the customer says they made (e.g. screenshot of a transfer). A PENDING booking must
 * still hold its slots; once a payment is pending the hold no longer expires.
 */
export async function recordPayment(db: TenantClient, bookingId: string, p: PaymentInput) {
    return db.$transaction(async (tx) => {
        const now = p.now ?? new Date();
        const b = await lockBooking(tx, bookingId);
        if (b.status === "PENDING") {
            const slots = await lockSlotsOfBooking(tx, bookingId);
            if (!slots.length || slots.some((x) => x.status !== "HELD")) throw new BookingError("The hold on these slots has ended", "STATE");
            if (slots.some((x) => x.heldUntil && x.heldUntil < now)) throw new BookingError("The hold on these slots has expired", "STATE");
        } else if (b.status !== "CONFIRMED") {
            throw new BookingError(`Booking is ${b.status}, it can't take payments`, "STATE");
        }
        const amount = new Prisma.Decimal(p.amount);
        if (amount.lte(0)) throw new BookingError("Amount must be more than 0");
        return tx.payment.create({
            data: { bookingId, amount, method: p.method, reference: p.reference, proofMediaPath: p.proofMediaPath },
        });
    }, TX);
}

/**
 * Staff verified a payment: marks it VERIFIED, updates the booking's payment status (PAID / PARTIAL)
 * and confirms the booking if it was still PENDING.
 */
export async function verifyPayment(db: TenantClient, paymentId: string, opts: { verifiedBy: string; now?: Date }) {
    return db.$transaction(async (tx) => {
        const now = opts.now ?? new Date();
        const payment = await tx.payment.findUnique({ where: { id: paymentId } });
        if (!payment) throw new BookingError("Payment not found", "NOT_FOUND");
        const b = await lockBooking(tx, payment.bookingId);
        const fresh = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
        if (fresh.status !== "PENDING") throw new BookingError(`Payment is already ${fresh.status}`, "STATE");

        await tx.payment.update({ where: { id: paymentId }, data: { status: "VERIFIED", verifiedBy: opts.verifiedBy, verifiedAt: now } });
        const paid = await tx.payment.aggregate({ where: { bookingId: b.id, status: "VERIFIED" }, _sum: { amount: true } });
        const due = b.totalAmount.sub(b.discountAmount);
        const paidSum = paid._sum.amount ?? new Prisma.Decimal(0);
        await tx.booking.update({ where: { id: b.id }, data: { paymentStatus: paidSum.gte(due) ? "PAID" : "PARTIAL" } });
        await audit(tx, b.businessId, opts.verifiedBy, "PAYMENT_VERIFIED", b.id, { paymentId, amount: fresh.amount.toString() });

        if (b.status === "PENDING") await confirmInTx(tx, b.id, opts.verifiedBy, now);
        return tx.booking.findUniqueOrThrow({ where: { id: b.id }, include: { payments: true } });
    }, TX);
}

/** Staff rejected a payment. A PENDING booking gets a fresh hold so the customer can send it again. */
export async function rejectPayment(db: TenantClient, paymentId: string, opts: { verifiedBy: string; reason?: string; now?: Date }) {
    return db.$transaction(async (tx) => {
        const now = opts.now ?? new Date();
        const payment = await tx.payment.findUnique({ where: { id: paymentId } });
        if (!payment) throw new BookingError("Payment not found", "NOT_FOUND");
        const b = await lockBooking(tx, payment.bookingId);
        const fresh = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
        if (fresh.status !== "PENDING") throw new BookingError(`Payment is already ${fresh.status}`, "STATE");

        await tx.payment.update({
            where: { id: paymentId },
            data: { status: "REJECTED", verifiedBy: opts.verifiedBy, verifiedAt: now, rejectReason: opts.reason?.slice(0, 255) },
        });
        if (b.status === "PENDING") {
            await lockSlotsOfBooking(tx, b.id);
            const s = await settings(tx, b.businessId);
            await tx.slot.updateMany({ where: { bookingId: b.id, status: "HELD" }, data: { heldUntil: new Date(now.getTime() + s.holdTimeoutMin * MIN) } });
        }
        await audit(tx, b.businessId, opts.verifiedBy, "PAYMENT_REJECTED", b.id, { paymentId, reason: opts.reason ?? null });
        return tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    }, TX);
}

// ───────────── jobs ─────────────

/**
 * Expire PENDING bookings whose hold ran out and that have no payment waiting for verification:
 * booking → EXPIRED, slots → AVAILABLE, HOLD_EXPIRY notice queued for the customer.
 * Returns the number of bookings expired.
 */
export async function releaseExpiredHolds(db: TenantClient, now = new Date()): Promise<number> {
    const candidates = await db.booking.findMany({
        where: {
            status: "PENDING",
            slots: { some: { status: "HELD", heldUntil: { lt: now } } },
            payments: { none: { status: "PENDING" } },
        },
        select: { id: true },
        take: 500,
    });

    let expired = 0;
    for (const { id } of candidates) {
        const done = await db.$transaction(async (tx) => {
            const b = await lockBooking(tx, id);
            if (b.status !== "PENDING") return false;
            if (await tx.payment.count({ where: { bookingId: id, status: "PENDING" } })) return false;
            const slots = await lockSlotsOfBooking(tx, id);
            if (!slots.some((x) => x.heldUntil && x.heldUntil < now)) return false; // hold was extended meanwhile

            await tx.slot.updateMany({ where: { bookingId: id }, data: { status: "AVAILABLE", bookingId: null, heldUntil: null } });
            await tx.booking.update({ where: { id }, data: { status: "EXPIRED" } });
            await tx.notificationQueue.create({
                data: { businessId: b.businessId, bookingId: id, customerId: b.customerId, type: "HOLD_EXPIRY", sendAt: now },
            });
            await audit(tx, b.businessId, "SYSTEM", "EXPIRE", id);
            return true;
        }, TX);
        if (done) expired++;
    }
    return expired;
}

/** CONFIRMED bookings that have ended become COMPLETED. */
export async function completePastBookings(db: TenantClient, now = new Date()): Promise<number> {
    return (await db.booking.updateMany({ where: { status: "CONFIRMED", endsAt: { lt: now } }, data: { status: "COMPLETED" } })).count;
}
