/**
 * WhatsAppInstance connection handling with a fake WhatsApp socket and a real (throwaway) wa_akg database:
 * one connection per session, late events from replaced sockets ignored, retries with backoff, and stops
 * only for logged-out / replaced / forbidden.
 * Needs a DISPOSABLE MySQL:
 *   docker run -d --name biz-test -e MYSQL_ROOT_PASSWORD=testpw -p 127.0.0.1:33309:3306 mysql:8.0
 *   BUSINESS_TEST_MYSQL_URL="mysql://root:testpw@127.0.0.1:33309/mysql" \
 *     npx tsx --test --test-force-exit src/lib/__tests__/whatsapp-instance-db.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { execFileSync } from "child_process";
import { EventEmitter } from "events";

const ROOT_URL = process.env.BUSINESS_TEST_MYSQL_URL;
const skip = !ROOT_URL ? "set BUSINESS_TEST_MYSQL_URL to run" : false;

interface FakeSocket {
    id: number;
    ended: boolean;
    ev: EventEmitter;
    creds: { me?: { id: string } };
    end: (err?: unknown) => void;
    sendMessage: () => Promise<unknown>;
    close: (code: number) => void;
    open: () => void;
}

describe("WhatsApp instance reconnects", { skip }, () => {
    const sfx = crypto.randomBytes(3).toString("hex");
    const mainDb = `wa_akg_inst_${sfx}`;
    const sockets: FakeSocket[] = [];
    let linkOnCreate = true; // whether new sockets behave as a linked device (creds.me set)
    let prisma: typeof import("../../lib/prisma").prisma;
    let WhatsAppInstance: typeof import("../../modules/whatsapp/instance").WhatsAppInstance;
    let delays: number[];

    const live = () => sockets.filter((s) => !s.ended);
    const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
    async function until(cond: () => boolean | Promise<boolean>, ms = 3000) {
        const end = Date.now() + ms;
        while (Date.now() < end) {
            if (await cond()) return;
            await tick(20);
        }
        assert.fail("timed out waiting for condition");
    }
    const io = { to: () => ({ emit: () => true }) } as never;
    const status = async (sessionId: string) => (await prisma.session.findUniqueOrThrow({ where: { sessionId } })).status;

    before(async () => {
        const u = new URL(ROOT_URL!);
        u.pathname = `/${mainDb}`;
        process.env.DATABASE_URL = u.toString();
        process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
        execFileSync("npx", ["prisma", "db", "push", "--skip-generate", "--schema", "prisma/schema.prisma"], { env: process.env, stdio: "pipe" });

        let n = 0;
        const makeWASocket = (cfg: { auth: { creds: { me?: { id: string } } } }) => {
            const ev = new EventEmitter();
            const s: FakeSocket = {
                id: ++n,
                ended: false,
                ev,
                creds: cfg.auth.creds,
                // like Baileys: ending a socket emits a late "close" event
                end: () => {
                    if (s.ended) return;
                    s.ended = true;
                    setTimeout(() => ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } }), 5);
                },
                sendMessage: async () => ({}),
                close: (code: number) => {
                    s.ended = true;
                    ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: code }, message: "fake" } } });
                },
                open: () => ev.emit("connection.update", { connection: "open" }),
            };
            if (linkOnCreate) cfg.auth.creds.me = { id: "923000000000:1@s.whatsapp.net" };
            sockets.push(s);
            return s;
        };
        ({ prisma } = await import("../../lib/prisma"));
        const instanceMod = await import("../../modules/whatsapp/instance");
        ({ WhatsAppInstance } = instanceMod);
        instanceMod.setSocketFactoryForTests(makeWASocket as never, async () => [2, 3000, 1]);
        const reconnect = await import("../../modules/whatsapp/reconnect");
        delays = reconnect.RECONNECT_DELAYS_MS;
        delays.splice(0, delays.length, 60, 120, 180, 240, 300, 360); // fast backoff for the test

        const user = await prisma.user.create({ data: { email: `inst-${sfx}@test.local`, password: "x" } });
        for (const id of ["s-drop", "s-race", "s-stop", "s-new"]) {
            await prisma.session.create({ data: { userId: user.id, name: id, sessionId: `${id}-${sfx}`, mode: "BUSINESS" } });
        }
    });

    after(async () => {
        if (!prisma) return;
        await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${mainDb}\``).catch(() => undefined);
        await prisma.$disconnect();
    });

    it("keeps one socket when Start is pressed several times at once", async () => {
        const inst = new WhatsAppInstance(`s-race-${sfx}`, "u", io);
        const before = sockets.length;
        await Promise.all([inst.init(), inst.init(), inst.init()]);
        assert.equal(sockets.length - before, 1, "three concurrent starts share one connection attempt");
        await inst.init(); // a later Start replaces the socket instead of adding one
        assert.equal(live().filter((s) => s.id > before).length, 1);
        await inst.shutdown();
        assert.equal(live().length, 0);
    });

    it("retries a linked session with growing gaps and ignores late events from replaced sockets", async () => {
        const sid = `s-drop-${sfx}`;
        const inst = new WhatsAppInstance(sid, "u", io);
        await inst.init();
        sockets.at(-1)!.open();
        await until(async () => (await status(sid)) === "CONNECTED");

        // Three drops in a row: more than the old limit of 3 retries in total
        for (let i = 1; i <= 4; i++) {
            const count = sockets.length;
            const t0 = Date.now();
            sockets.at(-1)!.close(428);
            await until(async () => (await status(sid)) === "DISCONNECTED");
            await until(() => sockets.length === count + 1);
            assert.ok(Date.now() - t0 >= delays[i - 1] - 15, `attempt ${i} waited its backoff`);
            assert.equal(live().length, 1, "never more than one live socket");
        }
        assert.equal(inst.isStopped, false, "still trying after 4 drops");

        // A Start click during the backoff replaces the pending retry instead of adding a socket
        sockets.at(-1)!.close(408);
        await until(async () => (await status(sid)) === "DISCONNECTED");
        const count = sockets.length;
        await inst.init();
        await tick(delays[4] + 100);
        assert.equal(sockets.length, count + 1, "the scheduled retry was cancelled by the manual start");

        // A late close event from an old socket changes nothing
        sockets.at(-1)!.open();
        await until(async () => (await status(sid)) === "CONNECTED");
        sockets[0].ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
        await tick(delays[0] + 100);
        assert.equal(await status(sid), "CONNECTED");
        assert.equal(sockets.length, count + 1, "no reconnect triggered by a stale socket");
        await inst.shutdown();
        await tick(50);
        assert.equal(live().length, 0);
    });

    it("stops (keeping the login) when another connection takes over, and deletes it when logged out", async () => {
        const sid = `s-stop-${sfx}`;
        const inst = new WhatsAppInstance(sid, "u", io);
        let removed = 0;
        inst.onRemovedFromManager = () => removed++;
        await inst.init();
        sockets.at(-1)!.open();
        await until(async () => (await status(sid)) === "CONNECTED");
        const count = sockets.length;
        sockets.at(-1)!.close(440);
        await until(async () => (await status(sid)) === "STOPPED");
        await tick(delays[0] + 100);
        assert.equal(sockets.length, count, "no retry: it would fight the other connection");
        assert.equal(removed, 1);

        // Started again by hand, then WhatsApp logs it out
        inst.isStopped = false;
        await inst.init();
        await prisma.authState.create({ data: { sessionId: sid, key: "test-key", value: {} } });
        assert.equal(await prisma.authState.count({ where: { sessionId: sid } }) > 0, true);
        sockets.at(-1)!.close(401);
        await until(async () => (await status(sid)) === "LOGGED_OUT");
        assert.equal(await prisma.authState.count({ where: { sessionId: sid } }), 0, "credentials deleted");
        await tick(delays[0] + 100);
        assert.equal(sockets.length, count + 1, "no retry after logout");
    });

    it("gives a session waiting for its first QR scan only a few tries", async () => {
        linkOnCreate = false;
        const sid = `s-new-${sfx}`;
        const inst = new WhatsAppInstance(sid, "u", io);
        const before = sockets.length;
        await inst.init();
        for (let i = 0; i < 4; i++) {
            const n = sockets.length;
            sockets.at(-1)!.close(405);
            if (i < 3) await until(() => sockets.length === n + 1);
        }
        await until(async () => (await status(sid)) === "STOPPED");
        assert.equal(sockets.length - before, 4, "1 start + 3 retries, then stop");
        linkOnCreate = true;
    });
});
