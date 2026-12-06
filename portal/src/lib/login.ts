import crypto from "crypto";
import bcrypt from "bcryptjs";
import { logger } from "@/lib/logger";
import { controlDb, tenantDb } from "@/modules/business/db/clients";
import { samePhone } from "@/modules/business/whatsapp/format";
import type { InternalSendRequest, InternalSendResult } from "@/modules/business/portal/internal";
import { sendViaWaAkg } from "./wa-akg";

/*
 * Login (plan §19.2): a 6-digit code sent on WhatsApp from the client's bot number, or a password the
 * user set. Answers never reveal whether a phone is registered.
 */

export const CODE_TTL_MIN = 5;
export const CODE_MAX_ATTEMPTS = 5;
const CODE_GAP_MS = 60_000;
const CODES_PER_HOUR = 5;
export const PASSWORD_MAX_FAILS = 5;
export const LOCK_MIN = 15;

type Sender = (req: InternalSendRequest) => Promise<InternalSendResult>;

let dummy: string | null = null;
const dummyHash = () => (dummy ??= bcrypt.hashSync("not-a-password", 10));

const hashCode = (salt: string, code: string) => crypto.createHash("sha256").update(`${salt}:${code}`).digest("hex");

/** Active accounts for a phone, in clients that are running. */
export function accountsForPhone(phone: string) {
    return controlDb().portalAccount.findMany({
        where: { phone, status: "ACTIVE", tenant: { status: { in: ["ACTIVE", "PAUSED"] } } },
        include: { tenant: { select: { id: true, name: true, businesses: { select: { id: true } } } } },
        orderBy: { createdAt: "asc" },
    });
}

/**
 * Create a code and send it from the first connected bot number among the businesses the phone is staff
 * of. Returns what happened, for logs and tests only; the API answers the same way in every case.
 */
export async function requestCode(phone: string, send: Sender = sendViaWaAkg, now = new Date()): Promise<"sent" | "unknown" | "throttled" | "offline"> {
    const accounts = await accountsForPhone(phone);
    if (!accounts.length) return "unknown";

    const ctl = controlDb();
    const recent = await ctl.portalLoginCode.findMany({ where: { phone, createdAt: { gt: new Date(now.getTime() - 3_600_000) } }, orderBy: { createdAt: "desc" } });
    if (recent.length >= CODES_PER_HOUR || (recent[0] && now.getTime() - recent[0].createdAt.getTime() < CODE_GAP_MS)) return "throttled";

    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const salt = crypto.randomBytes(12).toString("hex");
    // A new code replaces older ones
    await ctl.portalLoginCode.updateMany({ where: { phone, usedAt: null }, data: { usedAt: now } });
    await ctl.portalLoginCode.create({ data: { phone, salt, codeHash: hashCode(salt, code), expiresAt: new Date(now.getTime() + CODE_TTL_MIN * 60_000), createdAt: now } });

    const text = `Your business portal login code: *${code}*\nIt expires in ${CODE_TTL_MIN} minutes. Never share it — staff will never ask for it.`;
    for (const a of accounts) {
        const db = await tenantDb(a.tenant.id);
        const staff = await db.staff.findMany({ where: { businessId: { in: a.tenant.businesses.map((b) => b.id) } }, select: { businessId: true, phone: true } });
        const businessIds = [...new Set(staff.filter((s) => samePhone(s.phone, phone)).map((s) => s.businessId))];
        if (!businessIds.length) continue;
        try {
            const r = await send({ tenantId: a.tenant.id, businessIds, to: phone, text, audience: "STAFF" });
            if (r.sent) return "sent";
        } catch (e) {
            logger.warn("Portal", `Login code via ${a.tenant.name} failed: ${e instanceof Error ? e.message : e}`);
        }
    }
    return "offline";
}

/** Check a code. Returns the phone's accounts on success, null otherwise. A code works once. */
export async function verifyCode(phone: string, code: string, now = new Date()) {
    const ctl = controlDb();
    const row = await ctl.portalLoginCode.findFirst({ where: { phone, usedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: "desc" } });
    if (!row || row.attempts >= CODE_MAX_ATTEMPTS) return null;
    const ok = /^\d{6}$/.test(code) && crypto.timingSafeEqual(Buffer.from(hashCode(row.salt, code)), Buffer.from(row.codeHash));
    await ctl.portalLoginCode.update({
        where: { id: row.id },
        data: ok ? { usedAt: now } : { attempts: { increment: 1 }, ...(row.attempts + 1 >= CODE_MAX_ATTEMPTS ? { usedAt: now } : {}) },
    });
    if (!ok) return null;
    const accounts = await accountsForPhone(phone);
    return accounts.length ? accounts : null;
}

/**
 * Password login: the accounts of this phone whose password matches. Each wrong try counts against every
 * account of the phone that has a password; 5 in a row lock them for 15 minutes.
 */
export async function passwordLogin(phone: string, password: string, now = new Date()) {
    const accounts = (await accountsForPhone(phone)).filter((a) => a.passwordHash);
    const open = accounts.filter((a) => !a.lockedUntil || a.lockedUntil <= now);
    if (!open.length) {
        await bcrypt.compare(password, dummyHash()); // same timing either way
        return null;
    }
    const matched = [];
    for (const a of open) if (await bcrypt.compare(password, a.passwordHash!)) matched.push(a);
    if (matched.length) return matched;
    for (const a of open) {
        const fails = a.failedLogins + 1;
        await controlDb().portalAccount.update({
            where: { id: a.id },
            data: fails >= PASSWORD_MAX_FAILS ? { failedLogins: 0, lockedUntil: new Date(now.getTime() + LOCK_MIN * 60_000) } : { failedLogins: fails },
        });
    }
    return null;
}

export const PASSWORD_RULE = "At least 8 characters";
export const validPassword = (p: string) => p.length >= 8 && p.length <= 72;

export async function setPassword(accountId: string, password: string) {
    await controlDb().portalAccount.update({ where: { id: accountId }, data: { passwordHash: await bcrypt.hash(password, 10), failedLogins: 0, lockedUntil: null } });
}

export async function checkPassword(accountId: string, password: string): Promise<boolean> {
    const a = await controlDb().portalAccount.findUnique({ where: { id: accountId }, select: { passwordHash: true } });
    return !!a?.passwordHash && bcrypt.compare(password, a.passwordHash);
}
