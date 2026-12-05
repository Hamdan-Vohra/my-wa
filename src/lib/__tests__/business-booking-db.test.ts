/**
 * Booking engine against a real MySQL (row locks can't be unit-tested).
 * Skipped unless BUSINESS_TEST_MYSQL_URL points at a DISPOSABLE server, as root:
 *   docker run -d --name biz-test -e MYSQL_ROOT_PASSWORD=testpw -p 127.0.0.1:33309:3306 mysql:8.0
 *   BUSINESS_TEST_MYSQL_URL="mysql://root:testpw@127.0.0.1:33309/mysql" npx tsx --test src/lib/__tests__/business-booking-db.test.ts
 * Creates and drops its own database and DML-only user (like a real tenant).
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { PrismaClient as RawClient } from "@prisma/client";
import { PrismaClient as TenantClient } from "../../generated/business-tenant";
import { applyMigrations } from "../../modules/business/db/migrator";
import { seedSportsBooking } from "../../modules/business/types/sports-booking/seed";
import {
    BookingError,
    cancelBooking,
    completePastBookings,
    confirmBooking,
    holdSlots,
    recordPayment,
    rejectPayment,
    releaseExpiredHolds,
    syncBusinessSlots,
    upsertCustomer,
    verifyPayment,
} from "../../modules/business/booking/engine";

const ROOT_URL = process.env.BUSINESS_TEST_MYSQL_URL;
const TZ = "Asia/Karachi";
const BIZ = "biz_test_business";
const MIN = 60_000;

describe("booking engine on MySQL", { skip: !ROOT_URL && "set BUSINESS_TEST_MYSQL_URL to run" }, () => {
    const suffix = crypto.randomBytes(3).toString("hex");
    const dbName = `biz_enginetest_${suffix}`;
    const dbUser = `t_enginetest_${suffix}`;
    const password = crypto.randomBytes(18).toString("base64url");
    let root: RawClient;
    let db: TenantClient;

    const url = (database: string, user?: string, pw?: string) => {
        const u = new URL(ROOT_URL!);
        u.pathname = `/${database}`;
        if (user) {
            u.username = user;
            u.password = pw!;
        }
        u.searchParams.set("connection_limit", "25");
        return u.toString();
    };

    before(async () => {
        root = new RawClient({ datasourceUrl: url("mysql") });
        await root.$executeRawUnsafe(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
        await root.$executeRawUnsafe(`CREATE USER '${dbUser}'@'%' IDENTIFIED BY '${password}'`);
        await root.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${dbName}\`.* TO '${dbUser}'@'%'`);
        const admin = new RawClient({ datasourceUrl: url(dbName) });
        await applyMigrations(admin, "tenant");
        await admin.$disconnect();

        db = new TenantClient({ datasourceUrl: url(dbName, dbUser, password) });
        await seedSportsBooking(db, { businessId: BIZ, businessName: "Test Arena", ownerPhone: "923001234567" }, {
            facilities: [{ name: "Court 1", sport: "FUTSAL", indoor: true }, { name: "Court 2", sport: "PADEL", indoor: true }],
            open24x7: true,
            openTime: "00:00",
            closeTime: "00:00",
            slotDuration: 60,
            bufferMin: 0,
            maxAdvanceDays: 3,
            holdTimeoutMin: 15,
            offPeakPrice: 3000,
            peakPrice: 5000,
            peakStart: "17:00",
            peakEnd: "01:00",
            weekendPeak: true,
            paymentMethods: ["CASH", "JAZZCASH"],
            reminderMin: 60,
            welcomeMessage: "Hi",
        });
    });

    after(async () => {
        await db?.$disconnect();
        if (root) {
            await root.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${dbName}\``);
            await root.$executeRawUnsafe(`DROP USER IF EXISTS '${dbUser}'@'%'`);
            await root.$disconnect();
        }
    });

    /** Free slots of one facility, in time order, starting at least 3 hours from now. */
    async function freeSlots(facilityIndex = 0) {
        const facility = (await db.facility.findMany({ where: { businessId: BIZ }, orderBy: { sortOrder: "asc" } }))[facilityIndex];
        return db.slot.findMany({
            where: { businessId: BIZ, facilityId: facility.id, status: "AVAILABLE", startsAt: { gt: new Date(Date.now() + 3 * 60 * MIN) } },
            orderBy: { startsAt: "asc" },
        });
    }
    const customer = (n: number | string) => upsertCustomer(db, BIZ, `92300${String(n).padStart(7, "0")}@s.whatsapp.net`);
    const rejectsWith = async (p: Promise<unknown>, code: BookingError["code"], msg?: RegExp) => {
        await assert.rejects(p, (e: unknown) => e instanceof BookingError && e.code === code && (!msg || msg.test(e.message)));
    };

    it("generates slots once (re-running only fills gaps)", async () => {
        const first = await syncBusinessSlots(db, BIZ, TZ);
        assert.ok(first.created >= 2 * 2 * 24 && first.created <= 2 * 3 * 24, `created ${first.created}`);
        const again = await syncBusinessSlots(db, BIZ, TZ);
        assert.equal(again.created, 0);
        const prices = new Set((await db.slot.findMany({ where: { businessId: BIZ } })).map((s) => s.price.toString()));
        assert.ok([...prices].every((p) => ["3000", "5000"].includes(p)), [...prices].join(","));
    });

    it("lets exactly one of 20 parallel customers hold the same slot", async () => {
        const [slot] = await freeSlots();
        const customers = await Promise.all(Array.from({ length: 20 }, (_, i) => customer(100 + i)));
        const results = await Promise.allSettled(customers.map((c) => holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: [slot.id] })));
        const won = results.filter((r) => r.status === "fulfilled");
        const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
        assert.equal(won.length, 1);
        assert.ok(lost.every((r) => r.reason instanceof BookingError && r.reason.code === "UNAVAILABLE"), String(lost.find((r) => !(r.reason instanceof BookingError))?.reason));
        const after = await db.slot.findUniqueOrThrow({ where: { id: slot.id } });
        assert.equal(after.status, "HELD");
        assert.equal(await db.booking.count({ where: { slots: { some: { id: slot.id } } } }), 1);
        assert.equal(await db.booking.count({ where: { businessId: BIZ, status: "PENDING" } }), 1, "losers leave no booking behind");
    });

    it("never gives overlapping multi-slot holds the same slot", async () => {
        const free = await freeSlots(1);
        const a = await customer("a1");
        const b = await customer("b1");
        for (let i = 0; i + 3 <= 15; i += 3) {
            const [s1, s2, s3] = free.slice(i, i + 3);
            const r = await Promise.allSettled([
                holdSlots(db, { businessId: BIZ, customerId: a.id, slotIds: [s1.id, s2.id] }),
                holdSlots(db, { businessId: BIZ, customerId: b.id, slotIds: [s2.id, s3.id] }),
            ]);
            assert.equal(r.filter((x) => x.status === "fulfilled").length, 1, `round ${i / 3}`);
            const holders = await db.slot.findMany({ where: { id: { in: [s1.id, s2.id, s3.id] }, status: "HELD" } });
            assert.equal(holders.length, 2, "only the winner's two slots are held");
        }
    });

    it("validates slot picks", async () => {
        const free = await freeSlots();
        const c = await customer(200);
        await rejectsWith(holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: [free[0].id, free[2].id] }), "INVALID", /back to back/);
        await rejectsWith(holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: free.slice(0, 4).map((s) => s.id) }), "INVALID", /At most 3/);
        await rejectsWith(holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: [free[0].id], now: new Date(free[0].startsAt.getTime() + MIN) }), "UNAVAILABLE");
        await rejectsWith(holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: ["nope"] }), "NOT_FOUND");
        await db.customer.update({ where: { id: c.id }, data: { isBlocked: true } });
        await rejectsWith(holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: [free[0].id] }), "STATE", /blocked/);
    });

    it("holds two slots, totals the price and expires the hold", async () => {
        const free = await freeSlots();
        const c = await customer(300);
        const now = new Date();
        const booking = await holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: [free[0].id, free[1].id], now });
        assert.match(booking.bookingCode, /^BK-[A-Z2-9]{5}$/);
        assert.equal(booking.totalAmount.toString(), free[0].price.add(free[1].price).toString());
        assert.equal(booking.slotCount, 2);
        assert.equal(booking.startsAt.getTime(), free[0].startsAt.getTime());
        assert.equal(booking.endsAt.getTime(), free[1].endsAt.getTime());

        assert.equal(await releaseExpiredHolds(db, new Date(now.getTime() + 14 * MIN)), 0, "not yet");
        assert.ok((await releaseExpiredHolds(db, new Date(now.getTime() + 16 * MIN))) >= 1, "this one plus leftovers from earlier tests");
        assert.equal((await db.booking.findUniqueOrThrow({ where: { id: booking.id } })).status, "EXPIRED");
        const slots = await db.slot.findMany({ where: { id: { in: [free[0].id, free[1].id] } } });
        assert.ok(slots.every((s) => s.status === "AVAILABLE" && s.bookingId === null && s.heldUntil === null));
        assert.equal(await db.notificationQueue.count({ where: { bookingId: booking.id, type: "HOLD_EXPIRY" } }), 1);
        await rejectsWith(confirmBooking(db, booking.id), "STATE");
    });

    it("keeps a hold with a pending payment, then confirms on verification", async () => {
        const free = await freeSlots();
        const c = await customer(400);
        const booking = await holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: [free[0].id] });
        const payment = await recordPayment(db, booking.id, { amount: booking.totalAmount.toString(), method: "JAZZCASH", reference: "TX1" });

        assert.equal(await releaseExpiredHolds(db, new Date(Date.now() + 60 * MIN)), 0, "pending payment stops expiry");

        const verified = await verifyPayment(db, payment.id, { verifiedBy: "staff:923001234567" });
        assert.equal(verified.status, "CONFIRMED");
        assert.equal(verified.paymentStatus, "PAID");
        assert.equal((await db.slot.findUniqueOrThrow({ where: { id: free[0].id } })).status, "BOOKED");
        assert.equal((await db.customer.findUniqueOrThrow({ where: { id: c.id } })).totalBookings, 1);
        assert.equal(await db.notificationQueue.count({ where: { bookingId: booking.id, type: "REMINDER", status: "PENDING" } }), 1);
        await rejectsWith(verifyPayment(db, payment.id, { verifiedBy: "x" }), "STATE", /already VERIFIED/);

        const cancelled = await cancelBooking(db, booking.id, { reason: "rain", actor: "staff" });
        assert.equal(cancelled.status, "CANCELLED");
        assert.equal((await db.slot.findUniqueOrThrow({ where: { id: free[0].id } })).status, "AVAILABLE");
        assert.equal(await db.notificationQueue.count({ where: { bookingId: booking.id, status: "CANCELLED" } }), 1);
    });

    it("partly paid stays PARTIAL; a rejected payment extends the hold", async () => {
        const free = await freeSlots();
        const c = await customer(500);
        const now = new Date();
        const booking = await holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: [free[0].id], now });

        const bad = await recordPayment(db, booking.id, { amount: 1, method: "BANK_TRANSFER" });
        await rejectPayment(db, bad.id, { verifiedBy: "staff", reason: "blurry", now: new Date(now.getTime() + 10 * MIN) });
        const slot = await db.slot.findUniqueOrThrow({ where: { id: free[0].id } });
        assert.equal(slot.heldUntil!.getTime(), now.getTime() + 25 * MIN, "hold restarts from the rejection");
        assert.equal(await releaseExpiredHolds(db, new Date(now.getTime() + 20 * MIN)), 0);

        const half = await recordPayment(db, booking.id, { amount: booking.totalAmount.div(2).toString(), method: "CASH" });
        const r = await verifyPayment(db, half.id, { verifiedBy: "staff" });
        assert.equal(r.status, "CONFIRMED");
        assert.equal(r.paymentStatus, "PARTIAL");

        assert.equal(await completePastBookings(db, new Date(Date.now() + 10 * 24 * 60 * MIN)), 1);
        assert.equal((await db.booking.findUniqueOrThrow({ where: { id: booking.id } })).status, "COMPLETED");
    });

    it("refuses payments after the hold expired and actions on finished bookings", async () => {
        const free = await freeSlots();
        const c = await customer(600);
        const now = new Date();
        const booking = await holdSlots(db, { businessId: BIZ, customerId: c.id, slotIds: [free[0].id], now });
        await rejectsWith(recordPayment(db, booking.id, { amount: 10, method: "CASH", now: new Date(now.getTime() + 16 * MIN) }), "STATE", /expired/);
        await cancelBooking(db, booking.id);
        await rejectsWith(confirmBooking(db, booking.id), "STATE", /CANCELLED/);
    });

    it("removes past free slots on sync", async () => {
        const later = new Date(Date.now() + 2 * 24 * 60 * MIN);
        const r = await syncBusinessSlots(db, BIZ, TZ, later);
        assert.ok(r.removed > 0);
        assert.equal(await db.slot.count({ where: { businessId: BIZ, startsAt: { lt: later }, status: "AVAILABLE" } }), 0);
        assert.ok(r.created > 0, "window moved forward");
    });
});
