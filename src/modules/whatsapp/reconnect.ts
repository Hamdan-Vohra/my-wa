import { DisconnectReason } from "@whiskeysockets/baileys";

/*
 * What to do when WhatsApp closes a session's connection.
 *
 * Before: 3 retries 3 s apart, then the session stayed stopped until someone restarted it, so a short
 * network drop (router, Wi-Fi change, laptop sleep) took a bot offline for good.
 * Now: a session that has a saved login keeps retrying with growing gaps for as long as it takes.
 * It stops only when retrying can't help or would do harm:
 *   401 logged out          the device was unlinked: needs a new QR scan
 *   403 forbidden           WhatsApp refuses this account
 *   440 connection replaced the same login connected somewhere else (another server or a second copy
 *                           of WA-AKG on the same database); fighting over it gets the device logged out
 * A session that was never linked (waiting for a QR scan) stops when the QR expires and after a few
 * failed tries, as before: someone is watching the screen and can press Start again.
 */

/** Wait before reconnect attempt n (1-based): 5 s, 10 s, 30 s, 1 min, 2 min, then every 5 min. */
export const RECONNECT_DELAYS_MS = [5_000, 10_000, 30_000, 60_000, 120_000, 300_000];
/** Tries for a session that has never been linked (no saved login). */
export const UNLINKED_MAX_ATTEMPTS = 3;

export function reconnectDelay(attempt: number): number {
    return RECONNECT_DELAYS_MS[Math.min(Math.max(attempt, 1), RECONNECT_DELAYS_MS.length) - 1];
}

export type DisconnectAction =
    | { action: "logged_out"; reason: string }
    | { action: "stop"; reason: string }
    | { action: "restart_now"; reason: string }
    | { action: "retry"; reason: string; delayMs: number };

const NAMES: Record<number, string> = {
    [DisconnectReason.connectionClosed]: "connection closed",
    [DisconnectReason.connectionLost]: "connection lost / timed out", // 408 is both connectionLost and timedOut
    [DisconnectReason.connectionReplaced]: "connection replaced",
    [DisconnectReason.loggedOut]: "logged out",
    [DisconnectReason.badSession]: "bad session",
    [DisconnectReason.restartRequired]: "restart required",
    [DisconnectReason.multideviceMismatch]: "multi-device mismatch",
    [DisconnectReason.forbidden]: "forbidden",
    [DisconnectReason.unavailableService]: "service unavailable",
    405: "client version rejected",
};

/** "428 connection closed", "405 client version rejected", "no code" … for logs. */
export function describeDisconnect(code: number | undefined, message?: string): string {
    const base = code === undefined ? "no code" : `${code} ${NAMES[code] ?? "unknown"}`;
    return message && !base.includes(message.toLowerCase()) ? `${base}: ${message}` : base;
}

/**
 * @param code     Boom status code from lastDisconnect.error
 * @param linked   the session has a saved login (creds.me is set)
 * @param attempt  number of this reconnect attempt (1 for the first retry after a drop)
 */
export function classifyDisconnect(code: number | undefined, linked: boolean, attempt: number, message?: string): DisconnectAction {
    const reason = describeDisconnect(code, message);
    if (code === DisconnectReason.loggedOut) return { action: "logged_out", reason };
    if (code === DisconnectReason.forbidden) return { action: "stop", reason: `${reason}: WhatsApp refused this account` };
    if (code === DisconnectReason.connectionReplaced) {
        return { action: "stop", reason: `${reason}: this login connected somewhere else (another server or WA-AKG copy using the same database?)` };
    }
    // Normal right after a QR scan: WhatsApp asks the new device to reconnect once
    if (code === DisconnectReason.restartRequired) return { action: "restart_now", reason };
    if (!linked) {
        // 408 before linking = the QR expired; for a linked session it is an ordinary network drop
        if (code === DisconnectReason.timedOut) return { action: "stop", reason: `${reason}: the QR code was not scanned in time` };
        if (attempt > UNLINKED_MAX_ATTEMPTS) return { action: "stop", reason: `${reason}: gave up after ${UNLINKED_MAX_ATTEMPTS} tries while waiting for a QR scan` };
    }
    return { action: "retry", reason, delayMs: reconnectDelay(attempt) };
}
