/**
 * Full WhatsApp booking flow on one number shared by two businesses (plan phase 5 "done when"),
 * driven through the real message handler with a fake WhatsApp connection and a real MySQL.
 * Skipped unless BUSINESS_TEST_MYSQL_URL points at a DISPOSABLE server, as root:
 *   docker run -d --name biz-test -e MYSQL_ROOT_PASSWORD=testpw -p 127.0.0.1:33309:3306 mysql:8.0
 *   BUSINESS_TEST_MYSQL_URL="mysql://root:testpw@127.0.0.1:33309/mysql" npx tsx --test src/lib/__tests__/business-whatsapp-db.test.ts
 * Creates (and drops) a control database, a tenant database and its MySQL user.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import type { WAMessage } from "@whiskeysockets/baileys";
import type { WaPort } from "../../modules/business/whatsapp/port";

const ROOT_URL = process.env.BUSINESS_TEST_MYSQL_URL;
const SESSION = "wa-shared-test";
const OWN = "923000000000@s.whatsapp.net";
const STAFF_A = "923001110001";
const STAFF_B = "923001110002";

type Sent = { jid: string; text: string; image?: boolean };

describe("WhatsApp booking flow on MySQL", { skip: !ROOT_URL && "set BUSINESS_TEST_MYSQL_URL to run" }, () => {
    const sfx = crypto.randomBytes(3).toString("hex");
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "biz-media-"));
    let mods: Awaited<ReturnType<typeof load>>;
    let tenantId: string;
    let bizA: string, bizB: string;
    const sent: Sent[] = [];
    let ids = 0;

    const port: WaPort = {
        sessionId: SESSION,
        ownJids: () => [OWN],
        sendText: async (jid, text) => {
            const id = `BOT${++ids}`;
            mods.port.markBotSent(id);
            sent.push({ jid, text });
            return id;
        },
        sendImage: async (jid, _buf, caption) => {
            const id = `BOT${++ids}`;
            mods.port.markBotSent(id);
            sent.push({ jid, text: caption, image: true });
            return id;
        },
        downloadMedia: async () => Buffer.from("fake-jpeg-bytes"),
    };

    async function load() {
        const [provisioner, clients, seed, engine, handler, portMod, runtime, notifier] = await Promise.all([
            import("../../modules/business/db/provisioner"),
            import("../../modules/business/db/clients"),
            import("../../modules/business/types/sports-booking/seed"),
            import("../../modules/business/booking/engine"),
            import("../../modules/business/whatsapp/handler"),
            import("../../modules/business/whatsapp/port"),
            import("../../modules/business/whatsapp/runtime"),
            import("../../modules/business/whatsapp/notifier"),
        ]);
        return { provisioner, clients, seed, engine, handler, port: portMod, runtime, notifier };
    }

    const config = (facilities: { name: string; sport: "FUTSAL" | "PADEL"; indoor: boolean }[], payments: ("CASH" | "JAZZCASH")[], welcome: string) => ({
        facilities,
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
        weekendPeak: false,
        paymentMethods: payments,
        paymentInstructions: "JazzCash 0300-0000000 (Test Arena)",
        reminderMin: 60,
        welcomeMessage: welcome,
    });

    before(async () => {
        const u = new URL(ROOT_URL!);
        const at = (db: string) => { const x = new URL(u); x.pathname = `/${db}`; return x.toString(); };
        process.env.DATABASE_URL = at("wa_akg_unused");
        process.env.BUSINESS_DB_ADMIN_URL = at("mysql");
        process.env.BUSINESS_DATABASE_URL = at(`biz_ctl_test_${sfx}`);
        process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
        process.env.BUSINESS_MEDIA_DIR = mediaDir;
        mods = await load();

        await mods.provisioner.ensureControlPlane();
        ({ tenantId } = await mods.provisioner.createTenant({ slug: `wa_${sfx}`, name: "Goal Group", createdBy: "test", timezone: "Asia/Karachi", currency: "PKR" }));
        const ctl = mods.clients.controlDb();
        const ts = await ctl.tenantSession.create({ data: { tenantId, waSessionId: SESSION, label: "Shared number" } });
        bizA = (await ctl.business.create({ data: { tenantId, tenantSessionId: ts.id, businessType: "SPORTS_BOOKING", name: "Goal Arena DHA", slug: "dha", entryCode: "GOALDHA" } })).id;
        bizB = (await ctl.business.create({ data: { tenantId, tenantSessionId: ts.id, businessType: "SPORTS_BOOKING", name: "Goal Padel Club", slug: "padel", entryCode: "GOALPADEL" } })).id;

        const db = await mods.clients.tenantDb(tenantId);
        await mods.seed.seedSportsBooking(db, { businessId: bizA, businessName: "Goal Arena DHA", ownerPhone: `+${STAFF_A}` },
            config([{ name: "Court 1", sport: "FUTSAL", indoor: true }, { name: "Pitch A", sport: "FUTSAL", indoor: false }], ["CASH", "JAZZCASH"], "Welcome to {business}!"));
        await mods.seed.seedSportsBooking(db, { businessId: bizB, businessName: "Goal Padel Club", ownerPhone: `+${STAFF_B}` },
            config([{ name: "Padel 1", sport: "PADEL", indoor: true }], ["JAZZCASH"], "Padel time at {business}!"));
        await mods.engine.syncBusinessSlots(db, bizA, "Asia/Karachi");
        await mods.engine.syncBusinessSlots(db, bizB, "Asia/Karachi");
    });

    after(async () => {
        if (!mods) return;
        if (tenantId) await mods.provisioner.dropTenant(tenantId).catch((e) => console.error("dropTenant", e));
        await mods.clients.withAdmin((a) => a.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`biz_ctl_test_${sfx}\``));
        await mods.clients.disconnectAllBusinessClients();
        fs.rmSync(mediaDir, { recursive: true, force: true });
    });

    // ── helpers ──
    let mid = 0;
    const jidOf = (n: string) => `${n}@s.whatsapp.net`;
    function wa(from: string, message: object, opts: { fromMe?: boolean; id?: string; chat?: string } = {}): WAMessage {
        return { key: { remoteJid: opts.chat ?? jidOf(from), id: opts.id ?? `IN${++mid}`, fromMe: !!opts.fromMe }, message, pushName: `User ${from.slice(-3)}` } as unknown as WAMessage;
    }
    /** Send a text from a phone number, return the bot's replies to that chat. */
    async function text(from: string, body: string, opts: { fromMe?: boolean; id?: string; chat?: string } = {}) {
        const start = sent.length;
        await mods.handler.handleBusinessMessage(port, wa(from, { conversation: body }, opts));
        return sent.slice(start);
    }
    async function photo(from: string, caption = "") {
        const start = sent.length;
        await mods.handler.handleBusinessMessage(port, wa(from, { imageMessage: { caption, mimetype: "image/jpeg", fileLength: 15 } }));
        return sent.slice(start);
    }
    const to = (out: Sent[], who: string) => out.filter((s) => s.jid === jidOf(who)).map((s) => s.text).join("\n---\n");
    const codeIn = (s: string) => /\*?(BK-[A-Z2-9]{5})\*?/.exec(s)?.[1] ?? assert.fail(`no booking code in: ${s}`);
    const db = () => mods.clients.tenantDb(tenantId);

    const C1 = "923331000001";
    const C2 = "923331000002";
    const C3 = "923331000003";
    const C4 = "923331000004";
    let codeC1 = "";

    it("asks a new customer which venue, without storing anything yet", async () => {
        const out = to(await text(C1, "hi"), C1);
        assert.match(out, /Which venue/);
        assert.match(out, /1\. Goal Arena DHA\n2\. Goal Padel Club/);
        assert.equal(await (await db()).customer.count(), 0);
    });

    it("books a padel slot: venue → menu → day → 2 slots → confirm → proof → staff OK", async () => {
        assert.match(to(await text(C1, "2"), C1), /Padel time at Goal Padel Club!\n\n1\. Book a slot/);
        assert.match(to(await text(C1, "1"), C1), /\*Padel 1\*: which day\?\n1\. Today/, "single facility skips the court question");
        const list = to(await text(C1, "2"), C1);
        assert.match(list, /Free slots at \*Padel 1\* on .*:\n1\. \d\d:\d\d–\d\d:\d\d · PKR [\d,]+/);
        assert.match(to(await text(C1, "1-2"), C1), /Total: PKR [\d,]+\n\nHeld for you for 15 minutes\.\n1\. Confirm\n2\. Cancel/);

        const held = to(await text(C1, "1"), C1);
        assert.match(held, /held for you/);
        assert.match(held, /JazzCash 0300-0000000/);
        assert.doesNotMatch(held, /cash\*/, "padel club doesn't take cash");
        codeC1 = codeIn(held);

        const proof = await photo(C1, "TX 991");
        assert.match(to(proof, C1), new RegExp(`received your payment proof for booking \\*${codeC1}\\*`));
        const alert = proof.find((s) => s.jid === jidOf(STAFF_B));
        assert.ok(alert?.image, "staff of the padel club get the screenshot");
        assert.match(alert!.text, new RegExp(`Payment proof for \\*${codeC1}\\*[\\s\\S]*Note: TX 991[\\s\\S]*OK ${codeC1}`));
        assert.ok(!proof.some((s) => s.jid === jidOf(STAFF_A)), "the other venue's staff aren't alerted");

        const ok = await text(STAFF_B, `OK ${codeC1}`);
        assert.match(to(ok, STAFF_B), new RegExp(`✅ ${codeC1} confirmed \\(paid\\)`));
        assert.match(to(ok, C1), new RegExp(`Booking \\*${codeC1}\\* confirmed: Padel 1`));

        const b = await (await db()).booking.findUniqueOrThrow({ where: { bookingCode: codeC1 }, include: { slots: true, payments: true } });
        assert.equal(b.businessId, bizB);
        assert.equal(b.status, "CONFIRMED");
        assert.equal(b.paymentStatus, "PAID");
        assert.equal(b.slotCount, 2);
        assert.ok(b.slots.every((s) => s.status === "BOOKED"));
        assert.equal(b.payments[0].method, "JAZZCASH");
        assert.equal(b.payments[0].reference, "TX 991");
        assert.ok(fs.existsSync(path.join(mediaDir, b.payments[0].proofMediaPath!)), "proof saved outside the public media folder");
        assert.equal(await (await db()).notificationQueue.count({ where: { bookingId: b.id, type: "REMINDER", status: "PENDING" } }), 1);
    });

    it("lists the customer's bookings and keeps the chat copy", async () => {
        const out = to(await text(C1, "my bookings"), C1);
        assert.match(out, new RegExp(`\\*${codeC1}\\* · Padel 1 · .* · ✅ confirmed`));
        const msgs = await (await db()).chatMessage.findMany({ where: { conversation: { customer: { waJid: jidOf(C1) } } }, orderBy: { createdAt: "asc" } });
        assert.ok(msgs.some((m) => m.direction === "IN" && m.type === "IMAGE" && m.mediaPath));
        assert.ok(msgs.some((m) => m.direction === "OUT" && m.sender === "BOT" && /confirmed/.test(m.body ?? "")), "staff-triggered message is in the copy");
        assert.equal(msgs.filter((m) => m.direction === "IN").length, 7, "all but the first \"hi\", sent before a venue was chosen");
    });

    it("routes by entry code and books pay-at-venue, approved by staff", async () => {
        assert.match(to(await text(C2, "GOALDHA"), C2), /Welcome to Goal Arena DHA!/);
        assert.match(to(await text(C2, "1"), C2), /Which court \/ ground\?\n1\. Court 1 \(Futsal, indoor\)\n2\. Pitch A \(Futsal\)/);
        assert.match(to(await text(C2, "2"), C2), /\*Pitch A\*: which day\?/);
        await text(C2, "tomorrow");
        await text(C2, "3");
        assert.match(to(await text(C2, "1"), C2), /Paying at the venue instead\? Reply \*cash\*/);
        const cash = await text(C2, "cash");
        assert.match(to(cash, C2), /asked Goal Arena DHA to confirm booking \*BK-/);
        const code = codeIn(to(cash, C2));
        assert.match(to(cash, STAFF_A), new RegExp(`Pay-at-venue request \\*${code}\\*`));
        assert.equal(to(cash, STAFF_B), "");

        assert.match(to(await text(STAFF_B, `OK ${code}`), STAFF_B), /not found/, "staff of another venue can't touch it");
        const ok = await text(STAFF_A, `OK ${code}`);
        assert.match(to(ok, STAFF_A), /confirmed \(to be paid at the venue\)/);
        assert.match(to(ok, C2), /confirmed: Pitch A/);
        const b = await (await db()).booking.findUniqueOrThrow({ where: { bookingCode: code } });
        assert.equal(b.status, "CONFIRMED");
        assert.equal(b.paymentStatus, "UNPAID");
    });

    it("tells the slower of two customers the slot was just taken", async () => {
        for (const c of [C3, C4]) {
            await text(c, "GOALDHA");
            await text(c, "1");
            await text(c, "1"); // Court 1
            await text(c, "2"); // tomorrow
        }
        assert.match(to(await text(C3, "1"), C3), /Held for you/);
        const late = to(await text(C4, "1"), C4);
        assert.match(late, /Sorry, that slot was just taken\. Here are the free slots now:/);
        assert.match(late, /Free slots at \*Court 1\*/);
    });

    it("rejects a payment with a reason, then the customer cancels", async () => {
        const held = to(await text(C3, "1"), C3); // confirm C3's hold
        const code = codeIn(held);
        await photo(C3);
        const no = await text(STAFF_A, `NO ${code} amount does not match`);
        assert.match(to(no, STAFF_A), /rejected/);
        assert.match(to(no, C3), /couldn't verify the payment[\s\S]*Reason: amount does not match/);
        const p = await (await db()).payment.findFirstOrThrow({ where: { booking: { bookingCode: code } } });
        assert.equal(p.status, "REJECTED");

        assert.match(to(await text(C3, `cancel ${code.toLowerCase()}`), C3), new RegExp(`Booking \\*${code}\\* has been cancelled`));
        assert.equal((await (await db()).booking.findUniqueOrThrow({ where: { bookingCode: code } })).status, "CANCELLED");
    });

    it("continues an open conversation, and asks before resuming an old one", async () => {
        assert.match(to(await text(C1, "hello"), C1), /Padel time/, "open conversation: no venue question");
        await (await db()).conversation.updateMany({ where: { customer: { waJid: jidOf(C1) } }, data: { expiresAt: new Date(Date.now() - 1000) } });
        assert.match(to(await text(C1, "hello"), C1), /Welcome back! Continue with \*Goal Padel Club\*\?/);
        assert.match(to(await text(C1, "2"), C1), /Which venue would you like\?/);
        assert.match(to(await text(C1, "1"), C1), /Welcome to Goal Arena DHA!/);
    });

    it("stores the owner's phone replies and keeps the bot quiet until 'menu'", async () => {
        const staffMsg = await text(C2, "Hi, see you tomorrow!", { fromMe: true, id: "PHONE1" });
        assert.equal(staffMsg.length, 0);
        const stored = await (await db()).chatMessage.findFirst({ where: { waMessageId: "PHONE1" }, include: { conversation: true } });
        assert.equal(stored?.sender, "STAFF");
        assert.equal(stored?.conversation.state, "HUMAN_HANDOFF");
        assert.equal((await text(C2, "1")).length, 0, "bot stays quiet");
        assert.match(to(await text(C2, "menu"), C2), /Welcome to Goal Arena DHA/);

        await text(C2, "echo", { fromMe: true, id: "BOT1" }); // an id the bot sent earlier
        assert.equal(await (await db()).chatMessage.count({ where: { waMessageId: "BOT1", sender: "STAFF" } }), 0, "bot echoes are ignored");
    });

    it("answers staff commands in the owner's 'message yourself' chat", async () => {
        const out = await text("923000000000", "today", { fromMe: true, chat: OWN, id: "SELF1" });
        assert.equal(out[0]?.jid, OWN);
        assert.match(out[0].text, /No bookings today|Today's bookings/);
    });

    it("sends due reminders when the number is online", async () => {
        const t = await db();
        await t.notificationQueue.updateMany({ where: { type: "REMINDER", booking: { bookingCode: codeC1 } }, data: { sendAt: new Date(Date.now() - 1000) } });
        assert.deepEqual(await mods.notifier.sendDueNotifications(() => null), { sent: 0, dropped: 0, failed: 0 }, "offline: waits");
        const start = sent.length;
        const r = await mods.notifier.sendDueNotifications((sid) => (sid === SESSION ? port : null));
        assert.equal(r.sent, 1);
        assert.match(to(sent.slice(start), C1), new RegExp(`Reminder: Padel 1 at .* \\(booking \\*${codeC1}\\*\\)`));
        assert.equal(await t.notificationQueue.count({ where: { type: "REMINDER", status: "SENT" } }), 1);
    });

    it("stays silent while the tenant is paused", async () => {
        await mods.clients.controlDb().tenant.update({ where: { id: tenantId }, data: { status: "PAUSED" } });
        mods.runtime.invalidateSessionRuntime();
        assert.equal((await text(C1, "hi")).length, 0);
        await mods.clients.controlDb().tenant.update({ where: { id: tenantId }, data: { status: "ACTIVE" } });
        mods.runtime.invalidateSessionRuntime();
    });
});
