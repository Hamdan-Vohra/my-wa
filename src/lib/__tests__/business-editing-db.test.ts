/**
 * Editing a client and its businesses after setup, on a real MySQL (control, tenant and a throwaway wa_akg).
 * Skipped unless BUSINESS_TEST_MYSQL_URL points at a DISPOSABLE server, as root:
 *   docker run -d --name biz-test -e MYSQL_ROOT_PASSWORD=testpw -p 127.0.0.1:33309:3306 mysql:8.0
 *   BUSINESS_TEST_MYSQL_URL="mysql://root:testpw@127.0.0.1:33309/mysql" npx tsx --test --test-force-exit src/lib/__tests__/business-editing-db.test.ts
 * (--test-force-exit: the WhatsApp manager pulled in by session switching keeps a cron timer alive)
 * Creates (and drops) a wa_akg schema copy, a control database, a tenant database and its MySQL user.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { execFileSync } from "child_process";

const ROOT_URL = process.env.BUSINESS_TEST_MYSQL_URL;

describe("editing clients and businesses on MySQL", { skip: !ROOT_URL && "set BUSINESS_TEST_MYSQL_URL to run" }, () => {
    const sfx = crypto.randomBytes(3).toString("hex");
    const mainDb = `wa_akg_edit_${sfx}`;
    const S1 = `edit-s1-${sfx}`; // business number, linked
    const S2 = `edit-s2-${sfx}`; // personal number with stored chats, same admin
    const S3 = `edit-s3-${sfx}`; // another admin's number
    let mods: Awaited<ReturnType<typeof load>>;
    let tenantId: string, userId: string, bizA: string, bizB: string;

    async function load() {
        const [provisioner, clients, seed, engine, editing, requests, runtime, prismaMod] = await Promise.all([
            import("../../modules/business/db/provisioner"),
            import("../../modules/business/db/clients"),
            import("../../modules/business/types/sports-booking/seed"),
            import("../../modules/business/booking/engine"),
            import("../../modules/business/editing"),
            import("../../modules/business/requests"),
            import("../../modules/business/whatsapp/runtime"),
            import("../../lib/prisma"),
        ]);
        return { provisioner, clients, seed, engine, editing, requests, runtime, prisma: prismaMod.prisma };
    }

    const config = (facilities: string[]) => ({
        facilities: facilities.map((name) => ({ name, sport: "FUTSAL" as const, indoor: true })),
        open24x7: true, openTime: "00:00", closeTime: "00:00", slotDuration: 60, bufferMin: 0, maxAdvanceDays: 3,
        holdTimeoutMin: 15, offPeakPrice: 3000, peakPrice: 5000, peakStart: "17:00", peakEnd: "01:00", weekendPeak: false,
        paymentMethods: ["CASH" as const, "JAZZCASH" as const], paymentInstructions: "", reminderMin: 60, welcomeMessage: "Hi {business}",
    });

    before(async () => {
        const u = new URL(ROOT_URL!);
        const at = (db: string) => { const x = new URL(u); x.pathname = `/${db}`; return x.toString(); };
        process.env.DATABASE_URL = at(mainDb);
        process.env.BUSINESS_DB_ADMIN_URL = at("mysql");
        process.env.BUSINESS_DATABASE_URL = at(`biz_ctl_edit_${sfx}`);
        process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
        execFileSync("npx", ["prisma", "db", "push", "--skip-generate", "--schema", "prisma/schema.prisma"], { env: process.env, stdio: "pipe" });
        mods = await load();

        const user = await mods.prisma.user.create({ data: { email: `edit-${sfx}@test.local`, password: "x", role: "SUPERADMIN" } });
        const other = await mods.prisma.user.create({ data: { email: `other-${sfx}@test.local`, password: "x", role: "SUPERADMIN" } });
        userId = user.id;
        await mods.prisma.session.create({ data: { userId, name: "bot", sessionId: S1, mode: "BUSINESS", status: "CONNECTED" } });
        const s2 = await mods.prisma.session.create({ data: { userId, name: "spare", sessionId: S2, status: "LOGGED_OUT" } });
        await mods.prisma.message.create({ data: { sessionId: s2.id, remoteJid: "923009999999@s.whatsapp.net", fromMe: false, keyId: "K1", content: "private chat" } });
        await mods.prisma.session.create({ data: { userId: other.id, name: "theirs", sessionId: S3 } });

        await mods.provisioner.ensureControlPlane();
        // Names entered the wrong way round, as in the wizard bug report
        ({ tenantId } = await mods.provisioner.createTenant({
            slug: `ed_${sfx}`, name: "Hamza Hussain", contactName: "My Indoor Arena", contactPhone: "923042021751",
            createdBy: userId, timezone: "Asia/Karachi", currency: "PKR",
        }));
        const ctl = mods.clients.controlDb();
        const ts = await ctl.tenantSession.create({ data: { tenantId, waSessionId: S1, label: "bot" } });
        bizA = (await ctl.business.create({ data: { tenantId, tenantSessionId: ts.id, businessType: "SPORTS_BOOKING", name: "Arena", slug: "arena", entryCode: "ARENA" } })).id;
        bizB = (await ctl.business.create({ data: { tenantId, tenantSessionId: ts.id, businessType: "SPORTS_BOOKING", name: "Padel", slug: "padel", entryCode: "PADEL" } })).id;
        const db = await mods.clients.tenantDb(tenantId);
        for (const [id, name] of [[bizA, "Arena"], [bizB, "Padel"]]) {
            await mods.seed.seedSportsBooking(db, { businessId: id, businessName: name, ownerName: "My Indoor Arena", ownerPhone: "923042021751" }, config(["Court 1", "Court 2"]));
            await mods.engine.syncBusinessSlots(db, id, "Asia/Karachi");
        }
    });

    after(async () => {
        if (!mods) return;
        if (tenantId) await mods.provisioner.dropTenant(tenantId).catch((e) => console.error("dropTenant", e));
        await mods.clients.withAdmin(async (a) => {
            await a.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`biz_ctl_edit_${sfx}\``);
            await a.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${mainDb}\``);
        });
        await mods.prisma.$disconnect();
        await mods.clients.disconnectAllBusinessClients();
    });

    const db = () => mods.clients.tenantDb(tenantId);
    const patchTenant = (body: object) => mods.editing.updateTenant(tenantId, mods.requests.tenantPatchSchema.parse(body));
    const patchBiz = (id: string, body: object) => mods.editing.updateBusiness(id, mods.requests.businessPatchSchema.parse(body), userId);
    const rejects = async (p: () => Promise<unknown>, status: number, re: RegExp) =>
        assert.rejects(p, (e: Error & { status?: number }) => e.status === status && re.test(e.message));

    it("swaps client and contact names and moves the owner entry along", async () => {
        const r = await patchTenant({ name: "My Indoor Arena", contactName: "Hamza Hussain" });
        assert.equal(r.tenant.name, "My Indoor Arena");
        assert.equal(r.tenant.contactName, "Hamza Hussain");
        assert.deepEqual(r.owner, { updated: 2, added: 0 });
        const owners = await (await db()).staff.findMany({ where: { role: "OWNER" } });
        assert.deepEqual(owners.map((o) => [o.name, o.phone]), [["Hamza Hussain", "923042021751"], ["Hamza Hussain", "923042021751"]]);
    });

    it("changes the owner's phone (normalised), or leaves staff alone when asked", async () => {
        const r = await patchTenant({ contactPhone: "+92 304-555 0000" });
        assert.equal(r.tenant.contactPhone, "923045550000");
        assert.deepEqual(r.owner, { updated: 2, added: 0 });
        const r2 = await patchTenant({ contactName: "Someone Else", syncOwner: false });
        assert.deepEqual(r2.owner, { updated: 0, added: 0 });
        assert.equal((await (await db()).staff.findFirst({ where: { businessId: bizA, role: "OWNER" } }))?.name, "Hamza Hussain");
        await patchTenant({ contactName: "Hamza Hussain", syncOwner: false });
        assert.throws(() => mods.requests.tenantPatchSchema.parse({ contactPhone: "0300 1234567" }), /international format/);
    });

    it("edits name, entry code, profile, staff and payment methods", async () => {
        const r = await patchBiz(bizA, {
            name: "Arena DHA",
            entryCode: "arenadha",
            profile: { address: "Plot 5, DHA", mapUrl: "https://maps.app.goo.gl/abc", paymentInstructions: "" },
            staff: [
                ...(await (await db()).staff.findMany({ where: { businessId: bizA } })).map(({ id, name, phone, role, notifyOnBooking, canVerifyPayments }) => ({ id, name, phone, role, notifyOnBooking, canVerifyPayments })),
                { name: "Front desk", phone: "+92 300 1112233", role: "RECEPTION", notifyOnBooking: true, canVerifyPayments: false },
            ],
            paymentMethods: [{ method: "EASYPAISA", accountTitle: "Arena", accountNumber: "03001112233", isActive: true }],
        });
        assert.deepEqual(r.changes.sort(), ["entry code", "name", "payment methods", "profile", "staff"]);
        const biz = await mods.clients.controlDb().business.findUniqueOrThrow({ where: { id: bizA } });
        assert.equal(biz.name, "Arena DHA");
        assert.equal(biz.entryCode, "ARENADHA");
        const t = await db();
        assert.equal((await t.businessProfile.findUnique({ where: { businessId: bizA } }))?.paymentInstructions, null);
        assert.deepEqual((await t.staff.findMany({ where: { businessId: bizA }, orderBy: { role: "asc" } })).map((s) => [s.role, s.phone]),
            [["OWNER", "923045550000"], ["RECEPTION", "923001112233"]]);
        assert.deepEqual((await t.paymentMethod.findMany({ where: { businessId: bizA } })).map((p) => p.method), ["EASYPAISA"]);
        const rt = await mods.runtime.getSessionRuntime(S1);
        assert.ok(rt?.businesses.some((b) => b.entryCode === "ARENADHA"), "bot sees the new code right away");
    });

    it("refuses an entry code used on the same number, local phone formats and switching off every court", async () => {
        await rejects(() => patchBiz(bizA, { entryCode: "PADEL" }), 409, /already used by "Padel"/);
        assert.throws(() => mods.requests.businessPatchSchema.parse({ staff: [{ name: "X", phone: "03001234567", role: "RECEPTION", notifyOnBooking: true, canVerifyPayments: false }] }), /international/);
        const courts = await (await db()).facility.findMany({ where: { businessId: bizA } });
        await rejects(() => patchBiz(bizA, { facilities: courts.map((c) => ({ id: c.id, name: c.name, isActive: false })) }), 400, /at least one court/);
        await rejects(() => patchBiz(bizA, { paymentMethods: [{ method: "CASH", isActive: false }] }), 400, /payment method/);
    });

    it("shrinks and grows the booking window, and renames / switches off a court", async () => {
        const t = await db();
        const count = () => t.slot.count({ where: { businessId: bizA, status: "AVAILABLE" } });
        const before = await count();
        const shorter = await patchBiz(bizA, { settings: { maxAdvanceDays: 1, holdTimeoutMin: 20 } });
        assert.ok(shorter.slots && shorter.slots.removed > 0, "free slots beyond the new window are removed");
        assert.ok((await count()) < before);
        const longer = await patchBiz(bizA, { settings: { maxAdvanceDays: 3 } });
        assert.ok(longer.slots && longer.slots.created > 0);
        assert.equal((await t.slotSettings.findUnique({ where: { businessId: bizA } }))?.holdTimeoutMin, 20);

        const [c1, c2] = await t.facility.findMany({ where: { businessId: bizA }, orderBy: { sortOrder: "asc" } });
        await patchBiz(bizA, { facilities: [{ id: c1.id, name: "Main Court", isActive: true }, { id: c2.id, name: c2.name, isActive: false }] });
        assert.deepEqual((await t.facility.findMany({ where: { businessId: bizA }, orderBy: { sortOrder: "asc" } })).map((f) => [f.name, f.isActive]),
            [["Main Court", true], [c2.name, false]]);
    });

    it("moves a business to a personal number only after the purge is confirmed", async () => {
        await rejects(() => patchBiz(bizB, { whatsapp: { waSessionId: S3, confirmPurge: true } }), 409, /not yours/);
        await rejects(() => patchBiz(bizB, { whatsapp: { waSessionId: S2 } }), 400, /Confirm/);
        const r = await patchBiz(bizB, { whatsapp: { waSessionId: S2, confirmPurge: true } });
        assert.ok(r.changes.includes("WhatsApp number"));
        const s2 = await mods.prisma.session.findUniqueOrThrow({ where: { sessionId: S2 } });
        assert.equal(s2.mode, "BUSINESS");
        assert.equal(await mods.prisma.message.count({ where: { sessionId: s2.id } }), 0, "stored chats were purged");
        assert.deepEqual((await mods.runtime.getSessionRuntime(S2))?.businesses.map((b) => b.id), [bizB]);
        assert.deepEqual((await mods.runtime.getSessionRuntime(S1))?.businesses.map((b) => b.id), [bizA]);
    });

    it("pauses one business without touching the other", async () => {
        await patchBiz(bizA, { status: "PAUSED" });
        assert.deepEqual((await mods.runtime.getSessionRuntime(S1))?.businesses, []);
        await patchBiz(bizA, { status: "ACTIVE" });
        assert.equal((await mods.runtime.getSessionRuntime(S1))?.businesses.length, 1);
    });

    it("unlinks a number only once no business uses it, and can release it to personal mode", async () => {
        await rejects(() => mods.editing.unlinkSession(tenantId, S1, true), 409, /still uses/);
        await patchBiz(bizA, { whatsapp: { waSessionId: S2 } }); // already business mode: no purge confirmation needed
        const r = await mods.editing.unlinkSession(tenantId, S1, true);
        assert.deepEqual(r, { unlinked: S1, released: true });
        assert.equal((await mods.prisma.session.findUniqueOrThrow({ where: { sessionId: S1 } })).mode, "PERSONAL");
        assert.equal(await mods.runtime.getSessionRuntime(S1), null);
        assert.equal((await mods.runtime.getSessionRuntime(S2))?.businesses.length, 2);
    });
});
