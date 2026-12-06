import crypto from "crypto";
import { controlDb } from "@/modules/business/db/clients";

/*
 * Portal sessions (plan §19.2): a random token in an httpOnly cookie; only its sha256 is stored.
 * Sessions last 7 days from login. A pending choice of client (phone on several clients' staff lists)
 * is a short-lived HMAC-signed cookie.
 */

export const SESSION_COOKIE = "bp_session";
export const PENDING_COOKIE = "bp_pending";
export const SESSION_DAYS = 7;
const PENDING_MIN = 5;
const TOUCH_MS = 5 * 60 * 1000;

export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export interface CookieSpec {
    name: string;
    value: string;
    options: { httpOnly: true; sameSite: "lax"; secure: boolean; path: "/"; maxAge: number };
}

/** Secure cookies behind https (x-forwarded-proto from the reverse proxy); PORTAL_COOKIE_SECURE=true|false overrides. */
export function secureCookies(headers: Headers): boolean {
    const forced = process.env.PORTAL_COOKIE_SECURE;
    if (forced === "true") return true;
    if (forced === "false") return false;
    return (headers.get("x-forwarded-proto") ?? "").split(",")[0].trim() === "https";
}

const cookie = (name: string, value: string, maxAge: number, secure: boolean): CookieSpec => ({
    name, value, options: { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge },
});

export async function createSession(accountId: string, meta: { ip?: string | null; userAgent?: string | null; secure: boolean }): Promise<CookieSpec> {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = new Date();
    await controlDb().$transaction([
        controlDb().portalSession.create({
            data: {
                id: hashToken(token),
                accountId,
                expiresAt: new Date(now.getTime() + SESSION_DAYS * 86_400_000),
                ip: meta.ip?.slice(0, 64) ?? null,
                userAgent: meta.userAgent?.slice(0, 255) ?? null,
            },
        }),
        controlDb().portalAccount.update({ where: { id: accountId }, data: { lastLoginAt: now, failedLogins: 0, lockedUntil: null } }),
    ]);
    return cookie(SESSION_COOKIE, token, SESSION_DAYS * 86_400, meta.secure);
}

/** The session row for a cookie token, if it is still valid. Refreshes lastSeenAt every few minutes. */
export async function findSession(token: string | undefined | null) {
    if (!token || token.length > 100) return null;
    const id = hashToken(token);
    const s = await controlDb().portalSession.findUnique({ where: { id } });
    if (!s) return null;
    const now = Date.now();
    if (s.expiresAt.getTime() <= now) {
        await controlDb().portalSession.delete({ where: { id } }).catch(() => undefined);
        return null;
    }
    if (now - s.lastSeenAt.getTime() > TOUCH_MS) {
        await controlDb().portalSession.update({ where: { id }, data: { lastSeenAt: new Date(now) } }).catch(() => undefined);
    }
    return s;
}

export async function deleteSession(token: string | undefined | null) {
    if (!token) return;
    await controlDb().portalSession.deleteMany({ where: { id: hashToken(token) } });
}

export const clearCookie = (name: string, secure: boolean) => cookie(name, "", 0, secure);

// ───────────── pending client choice ─────────────

function pendingKey(): Buffer {
    const key = process.env.ENCRYPTION_KEY;
    if (!key) throw new Error("ENCRYPTION_KEY is not set");
    return crypto.createHmac("sha256", key).update("business-portal:pending-login").digest();
}

export function signPending(accountIds: string[], secure: boolean, now = Date.now()): CookieSpec {
    const body = Buffer.from(JSON.stringify({ a: accountIds, e: now + PENDING_MIN * 60_000 })).toString("base64url");
    const sig = crypto.createHmac("sha256", pendingKey()).update(body).digest("base64url");
    return cookie(PENDING_COOKIE, `${body}.${sig}`, PENDING_MIN * 60, secure);
}

export function readPending(value: string | undefined | null, now = Date.now()): string[] | null {
    if (!value) return null;
    const [body, sig] = value.split(".");
    if (!body || !sig) return null;
    const expected = crypto.createHmac("sha256", pendingKey()).update(body).digest();
    const given = Buffer.from(sig, "base64url");
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    try {
        const { a, e } = JSON.parse(Buffer.from(body, "base64url").toString()) as { a: string[]; e: number };
        return Array.isArray(a) && typeof e === "number" && e > now ? a : null;
    } catch {
        return null;
    }
}
