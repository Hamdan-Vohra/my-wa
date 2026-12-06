/**
 * Business portal login and access rules (plan §19.2–19.3) on a real MySQL, with a fake WA-AKG sender.
 * Skipped unless BUSINESS_TEST_MYSQL_URL points at a DISPOSABLE server, as root:
 *   docker run -d --name biz-test -e MYSQL_ROOT_PASSWORD=testpw -p 127.0.0.1:33309:3306 mysql:8.0
 *   BUSINESS_TEST_MYSQL_URL="mysql://root:testpw@127.0.0.1:33309/mysql" npx tsx --test --test-force-exit src/lib/__tests__/business-portal-db.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import type { InternalSendRequest, InternalSendResult } from "../../modules/business/portal/internal";

const ROOT_URL = process.env.BUSINESS_TEST_MYSQL_URL;
const OWNER = "923041110001";
const DESK = "923041110002";

describe("business portal login on MySQL", { skip: !ROOT_URL && "set BUSINESS_TEST_MYSQL_URL to run" }, () => {
    const sfx = crypto.randomBytes(3).toString("hex");
    let mods: Awaited<ReturnType<typeof load>>;
    let tenantA: string, tenantB: string, bizA: string;
    const sent: InternalSendRequest[] = [];
    let online = new Set<string>(); // tenants whose bot number is "connected"
    const sender = async (req: InternalSendRequest): Promise<InternalSendResult> => {
        sent.push(req);
        return online.has(req.tenantId) ? { sent: true, businessId: req.businessIds[0], waMessageId: "X" } : { sent: false, reason: "offline" };
    };
    const lastCode = () => /\*(\d{6})\*/.exec(sent.at(-1)?.text ?? "")?.[1] ?? assert.fail("no code sent");

    async function load() {
        const [provisioner, clients, seed, accounts, login, session, auth] = await Promise.all([
            import("../../modules/business/db/provisioner"),
            import("../../modules/business/db/clients"),
            import("../../modules/business/types/sports-booking/seed"),
            import("../../modules/business/portal/accounts"),
            import("../../../portal/src/lib/login"),
            import("../../../portal/src/lib/session"),
            import("../../../portal/src/lib/auth"),
        ]);
        return { provisioner, clients, seed, accounts, login, session, auth };
    }

    const config = {
        facilities: [{ name: "Court 1", sport: "FUTSAL" as const, indoor: true }],
        open24x7: true, openTime: "00:00", closeTime: "00:00", slotDuration: 60, bufferMin: 0, maxAdvanceDays: 2,
        holdTimeoutMin: 15, offPeakPrice: 3000, peakPrice: 5000, peakStart: "17:00", peakEnd: "01:00", weekendPeak: false,
        paymentMethods: ["CASH" as const], paymentInstructions: "", reminderMin: 60, welcomeMessage: "Hi",
    };

    async function makeTenant(slug: string, name: string, ownerName: string) {
        const { tenantId } = await mods.provisioner.createTenant({ slug, name, createdBy: "test", timezone: "Asia/Karachi", currency: "PKR" });
        const ctl = mods.clients.controlDb();
        const ts = await ctl.tenantSession.create({ data: { tenantId, waSessionId: `portal-${slug}`, label: "bot" } });
        const biz = await ctl.business.create({ data: { tenantId, tenantSessionId: ts.id, businessType: "SPORTS_BOOKING", name, slug: "main", entryCode: "MAIN" } });
        await mods.seed.seedSportsBooking(await mods.clients.tenantDb(tenantId), { businessId: biz.id, businessName: name, ownerName, ownerPhone: OWNER }, config);
        return { tenantId, businessId: biz.id };
    }

    before(async () => {
        const u = new URL(ROOT_URL!);
        const at = (db: string) => { const x = new URL(u); x.pathname = `/${db}`; return x.toString(); };
        process.env.DATABASE_URL = at("wa_akg_unused");
        process.env.BUSINESS_DB_ADMIN_URL = at("mysql");
        process.env.BUSINESS_DATABASE_URL = at(`biz_ctl_portal_${sfx}`);
        process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
        mods = await load();
        await mods.provisioner.ensureControlPlane();
        ({ tenantId: tenantA, businessId: bizA } = await makeTenant(`pa_${sfx}`, "Arena A", "Hamza"));
        ({ tenantId: tenantB } = await makeTenant(`pb_${sfx}`, "Arena B", "Hamza"));
        const db = await mods.clients.tenantDb(tenantA);
        await db.staff.create({ data: { businessId: bizA, name: "Front desk", phone: `+${DESK}`, role: "RECEPTION" } });
    });

    after(async () => {
        if (!mods) return;
        for (const t of [tenantA, tenantB]) if (t) await mods.provisioner.dropTenant(t).catch((e) => console.error("dropTenant", e));
        await mods.clients.withAdmin((a) => a.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`biz_ctl_portal_${sfx}\``));
        await mods.clients.disconnectAllBusinessClients();
    });

    it("creates one login per staff phone, and is safe to repeat", async () => {
        assert.deepEqual(await mods.accounts.syncPortalAccounts(tenantA), { added: 2, updated: 0, disabled: 0 });
        assert.deepEqual(await mods.accounts.syncPortalAccounts(tenantA), { added: 0, updated: 0, disabled: 0 });
        await mods.accounts.syncPortalAccounts(tenantB);
        const rows = await mods.clients.controlDb().portalAccount.findMany({ where: { tenantId: tenantA }, orderBy: { phone: "asc" } });
        assert.deepEqual(rows.map((r) => [r.phone, r.name]), [[OWNER, "Hamza"], [DESK, "Front desk"]], "phones stored as digits");
    });

    it("sends a code only to registered phones, from a connected bot, at most once a minute", async () => {
        online = new Set([tenantA]);
        assert.equal(await mods.login.requestCode("923009999999", sender), "unknown");
        assert.equal(sent.length, 0);
        const t0 = new Date();
        assert.equal(await mods.login.requestCode(DESK, sender, t0), "sent");
        assert.deepEqual({ ...sent.at(-1), text: undefined }, { tenantId: tenantA, businessIds: [bizA], to: DESK, audience: "STAFF", text: undefined });
        assert.equal(await mods.login.requestCode(DESK, sender, new Date(t0.getTime() + 30_000)), "throttled");
    });

    it("accepts a code once, and burns it after 5 wrong tries", async () => {
        const code = lastCode();
        const wrong = code === "000000" ? "111111" : "000000";
        for (let i = 0; i < 5; i++) assert.equal(await mods.login.verifyCode(DESK, wrong), null);
        assert.equal(await mods.login.verifyCode(DESK, code), null, "right code no longer works after 5 misses");

        await mods.login.requestCode(DESK, sender, new Date(Date.now() + 2 * 60_000));
        const fresh = lastCode();
        const accounts = await mods.login.verifyCode(DESK, fresh);
        assert.equal(accounts?.length, 1);
        assert.equal(await mods.login.verifyCode(DESK, fresh), null, "a code works once");
    });

    it("tries the next client when the first one's bot is offline", async () => {
        online = new Set([tenantB]);
        const before = sent.length;
        assert.equal(await mods.login.requestCode(OWNER, sender, new Date(Date.now() + 10 * 60_000)), "sent");
        assert.deepEqual(sent.slice(before).map((s) => s.tenantId), [tenantA, tenantB]);
        const accounts = await mods.login.verifyCode(OWNER, lastCode(), new Date(Date.now() + 10 * 60_000));
        assert.deepEqual(accounts?.map((a) => a.tenant.name).sort(), ["Arena A", "Arena B"], "owner of two clients picks one after the code");
    });

    it("loads the user with their role per business, and cuts access when they leave the staff list", async () => {
        const [desk] = await mods.login.accountsForPhone(DESK);
        const cookie = await mods.session.createSession(desk.id, { ip: "127.0.0.1", userAgent: "test", secure: false });
        const user = await mods.auth.loadPortalUser(cookie.value);
        assert.equal(user?.tenant.id, tenantA);
        assert.deepEqual(user?.businesses.map((b) => [b.id, b.role, b.canVerifyPayments]), [[bizA, "RECEPTION", false]]);
        assert.equal(await mods.auth.loadPortalUser("not-a-token"), null);

        const db = await mods.clients.tenantDb(tenantA);
        await db.staff.deleteMany({ where: { businessId: bizA, role: "RECEPTION" } });
        assert.equal(await mods.auth.loadPortalUser(cookie.value), null, "no staff row → no access, right away");
        assert.deepEqual(await mods.accounts.syncPortalAccounts(tenantA), { added: 0, updated: 0, disabled: 1 });
        assert.equal(await mods.clients.controlDb().portalSession.count({ where: { accountId: desk.id } }), 0, "sessions ended");
        assert.equal(await mods.login.requestCode(DESK, sender, new Date(Date.now() + 20 * 60_000)), "unknown");
    });

    it("logs in with a password and locks after 5 wrong ones", async () => {
        const [ownerA] = (await mods.login.accountsForPhone(OWNER)).filter((a) => a.tenantId === tenantA);
        await mods.login.setPassword(ownerA.id, "correct horse");
        assert.equal((await mods.login.passwordLogin(OWNER, "correct horse"))?.[0].id, ownerA.id);
        for (let i = 0; i < 5; i++) assert.equal(await mods.login.passwordLogin(OWNER, "nope nope"), null);
        assert.equal(await mods.login.passwordLogin(OWNER, "correct horse"), null, "locked");
        assert.equal((await mods.login.passwordLogin(OWNER, "correct horse", new Date(Date.now() + 16 * 60_000)))?.length, 1, "unlocked after 15 min");
    });

    it("expires sessions and removes them with the client", async () => {
        const [ownerA] = (await mods.login.accountsForPhone(OWNER)).filter((a) => a.tenantId === tenantA);
        const cookie = await mods.session.createSession(ownerA.id, { secure: false });
        await mods.clients.controlDb().portalSession.update({ where: { id: mods.session.hashToken(cookie.value) }, data: { expiresAt: new Date(Date.now() - 1000) } });
        assert.equal(await mods.auth.loadPortalUser(cookie.value), null);

        await mods.provisioner.dropTenant(tenantB);
        assert.equal(await mods.clients.controlDb().portalAccount.count({ where: { tenantId: tenantB } }), 0, "accounts go with the client");
        tenantB = "";
    });
});
