import type { WAMessage } from "@whiskeysockets/baileys";
import { logger } from "@/lib/logger";
import { tenantDb, type TenantClient } from "../db/clients";
import { upsertCustomer } from "../booking/engine";
import { logMessage, openConversation, saveConversation } from "./conversation";
import { customerTurn, type Turn } from "./flow";
import { normalizeCommand, parseSelection } from "./format";
import { parseIncoming, type Incoming } from "./message";
import { isBotSent, type WaPort } from "./port";
import { getSessionRuntime, loadBusiness, type BusinessRef, type SessionRuntime } from "./runtime";
import { findStaff, ownerActor, runStaffCommand, sendStaffAlerts } from "./staff";

/*
 * Entry point for every message on a BUSINESS session (plan §1, §8). Nothing is written to wa_akg.
 *
 * Routing when one number serves several businesses:
 *   1. the message starts with a business's entry code (wa.me/<number>?text=CODE)
 *   2. an open conversation with the business the customer last talked to (session_routes)
 *   3. that business, after "Continue with X? 1 Yes / 2 Choose another"
 *   4. "Which venue?" list (a single business is picked directly)
 * Until a business is chosen nothing is stored: there is no business to store it under. The pending
 * question lives in memory (30 min); after a restart the customer is simply asked again.
 *
 * Messages of one chat are handled one at a time, in order.
 */

const CHOICE_TTL_MS = 30 * 60 * 1000;
type Pending = { kind: "choose"; ids: string[]; at: number } | { kind: "continue"; lastId: string; at: number };
const g = globalThis as unknown as { __bizPending?: Map<string, Pending>; __bizChains?: Map<string, Promise<void>> };
const pendingMap = (): Map<string, Pending> => (g.__bizPending ??= new Map());
const chains = (): Map<string, Promise<void>> => (g.__bizChains ??= new Map());

/** Queue a message behind earlier ones from the same chat. Never throws. */
export function handleBusinessMessage(port: WaPort, msg: WAMessage): Promise<void> {
    const key = `${port.sessionId}|${msg.key?.remoteJid}`;
    const prev = chains().get(key) ?? Promise.resolve();
    const next = prev
        .then(() => processMessage(port, msg))
        .catch((e) => logger.error("Business", `Message handling failed on ${port.sessionId}: ${e instanceof Error ? e.stack ?? e.message : e}`));
    chains().set(key, next);
    void next.finally(() => {
        if (chains().get(key) === next) chains().delete(key);
    });
    return next;
}

async function processMessage(port: WaPort, msg: WAMessage) {
    const inc = parseIncoming(msg);
    if (!inc) return;
    if (inc.fromMe && isBotSent(inc.id)) return; // our own bot message echoing back

    const rt = await getSessionRuntime(port.sessionId);
    if (!rt || rt.tenant.status !== "ACTIVE" || !rt.businesses.length) return; // paused / not linked: stay silent
    const db = await tenantDb(rt.tenant.id);

    if (inc.fromMe) return ownMessage(port, db, rt, inc);

    // Staff commands from a staff member's phone
    const staff = /^\s*(ok|okay|confirm|approve|no|reject|decline|today|bookings|staff)\b/i.test(inc.text)
        ? await findStaff(db, rt, inc.phone)
        : null;
    if (staff) {
        const reply = await runStaffCommand(port, db, rt, staff, inc.text);
        if (reply) {
            await port.sendText(inc.jid, reply);
            return;
        }
    }

    const routed = await route(port, db, rt, inc);
    if (!routed) return;
    await runTurn(port, db, rt, routed.business, inc, msg, routed.fresh);
}

// ───────────── routing ─────────────

async function setRoute(db: TenantClient, waSessionId: string, waJid: string, businessId: string) {
    await db.sessionRoute.upsert({
        where: { waSessionId_waJid: { waSessionId, waJid } },
        create: { waSessionId, waJid, businessId },
        update: { businessId },
    });
}

function venueQuestion(port: WaPort, rt: SessionRuntime, inc: Incoming, key: string, intro = "Hi! Which venue would you like?") {
    pendingMap().set(key, { kind: "choose", ids: rt.businesses.map((b) => b.id), at: Date.now() });
    const lines = rt.businesses.map((b, i) => `${i + 1}. ${b.name}`);
    return port.sendText(inc.jid, `${intro}\n${lines.join("\n")}\n\nReply with a number.`);
}

async function route(port: WaPort, db: TenantClient, rt: SessionRuntime, inc: Incoming): Promise<{ business: BusinessRef; fresh: boolean } | null> {
    const key = `${port.sessionId}|${inc.jid}`;
    const pick = async (business: BusinessRef, fresh: boolean) => {
        pendingMap().delete(key);
        await setRoute(db, port.sessionId, inc.jid, business.id);
        return { business, fresh };
    };

    // 1. entry code
    const first = inc.text.trim().split(/\s+/)[0]?.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const byCode = first ? rt.businesses.find((b) => b.entryCode === first) : undefined;
    if (byCode) return pick(byCode, true);

    // answer to a question asked earlier
    const pending = pendingMap().get(key);
    if (pending && Date.now() - pending.at < CHOICE_TTL_MS) {
        const cmd = normalizeCommand(inc.text);
        if (pending.kind === "continue") {
            const last = rt.businesses.find((b) => b.id === pending.lastId);
            if (last && ["1", "yes", "y", "haan", "ok"].includes(cmd)) return pick(last, true);
            if (["2", "no", "n", "other", "another"].includes(cmd) || !last) {
                await venueQuestion(port, rt, inc, key, "Which venue would you like?");
                return null;
            }
            await port.sendText(inc.jid, `Continue with *${last.name}*?\n1. Yes\n2. Choose another venue`);
            return null;
        }
        const options = pending.ids.map((id) => rt.businesses.find((b) => b.id === id)).filter((b): b is BusinessRef => !!b);
        const sel = parseSelection(cmd, options.length);
        if (sel?.length === 1) return pick(options[sel[0] - 1], true);
        await venueQuestion(port, rt, inc, key, "Please reply with the number of the venue:");
        return null;
    }

    // 2./3. the business the customer talked to last
    const routeRow = await db.sessionRoute.findUnique({ where: { waSessionId_waJid: { waSessionId: port.sessionId, waJid: inc.jid } } });
    const last = routeRow ? rt.businesses.find((b) => b.id === routeRow.businessId) : undefined;
    if (last) {
        if (rt.businesses.length === 1) return { business: last, fresh: false };
        const open = await db.conversation.findFirst({
            where: { businessId: last.id, waSessionId: port.sessionId, customer: { waJid: inc.jid }, expiresAt: { gt: new Date() } },
            select: { id: true },
        });
        if (open) return { business: last, fresh: false };
        pendingMap().set(key, { kind: "continue", lastId: last.id, at: Date.now() });
        await port.sendText(inc.jid, `Welcome back! Continue with *${last.name}*?\n1. Yes\n2. Choose another venue`);
        return null;
    }

    // 4. first contact
    if (rt.businesses.length === 1) return pick(rt.businesses[0], false);
    await venueQuestion(port, rt, inc, key);
    return null;
}

// ───────────── customer turn ─────────────

async function runTurn(port: WaPort, db: TenantClient, rt: SessionRuntime, ref: BusinessRef, inc: Incoming, raw: WAMessage, fresh: boolean) {
    const now = new Date();
    const biz = await loadBusiness(db, ref);
    const customer = await upsertCustomer(db, ref.id, inc.jid, { name: inc.pushName ?? undefined, phone: inc.phone ?? undefined });
    const conv = await openConversation(db, ref.id, customer.id, port.sessionId, now);
    const logged = await logMessage(db, conv.id, {
        direction: "IN",
        sender: "CUSTOMER",
        type: inc.type,
        body: inc.text || null,
        waMessageId: inc.id,
    });

    const turn: Turn = { port, db, rt, biz, customer, conv, inc, raw, now, fresh, inMessageId: logged.id, out: [], alerts: [] };
    await customerTurn(turn);
    await saveConversation(db, conv, now);

    for (const text of turn.out) {
        const waMessageId = await port.sendText(inc.jid, text);
        await logMessage(db, conv.id, { direction: "OUT", sender: "BOT", body: text, waMessageId });
    }
    await sendStaffAlerts(port, biz.staff, turn.alerts).catch((e) =>
        logger.warn("Business", `Staff alert failed for ${ref.slug}: ${e instanceof Error ? e.message : e}`)
    );
}

// ───────────── messages typed on the business phone itself ─────────────

/**
 * fromMe messages that the bot didn't send: the owner typing on the phone.
 * In "message yourself" → staff commands. In a customer chat → stored as a STAFF reply, and the bot
 * steps back (HUMAN_HANDOFF) for that customer until they type "menu" or 12 h pass.
 */
async function ownMessage(port: WaPort, db: TenantClient, rt: SessionRuntime, inc: Incoming) {
    const own = port.ownJids();
    if (own.includes(inc.jid)) {
        const reply = await runStaffCommand(port, db, rt, ownerActor(rt), inc.text);
        if (reply) await port.sendText(inc.jid, reply);
        return;
    }

    const routeRow = await db.sessionRoute.findUnique({ where: { waSessionId_waJid: { waSessionId: port.sessionId, waJid: inc.jid } } });
    const ref = rt.businesses.find((b) => b.id === routeRow?.businessId) ?? (rt.businesses.length === 1 ? rt.businesses[0] : undefined);
    if (!ref) return; // can't tell which business this chat belongs to
    const now = new Date();
    const customer = await upsertCustomer(db, ref.id, inc.jid, { phone: inc.phone ?? undefined });
    const conv = await openConversation(db, ref.id, customer.id, port.sessionId, now);
    await logMessage(db, conv.id, { direction: "OUT", sender: "STAFF", type: inc.type, body: inc.text || null, waMessageId: inc.id });
    conv.state = "HUMAN_HANDOFF";
    await saveConversation(db, conv, now);
}
