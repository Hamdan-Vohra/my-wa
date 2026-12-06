import crypto from "crypto";

/**
 * Shared secret between the business portal and WA-AKG for the private send endpoint (plan §19.1).
 * The endpoint is off unless PORTAL_INTERNAL_SECRET has at least 32 characters.
 */
export const INTERNAL_SECRET_HEADER = "x-portal-secret";

export function internalSecret(): string | null {
    const s = process.env.PORTAL_INTERNAL_SECRET ?? "";
    return s.length >= 32 ? s : null;
}

/** Constant-time comparison of the header value with the configured secret. */
export function checkInternalSecret(given: string | null): boolean {
    const expected = internalSecret();
    if (!expected || !given) return false;
    const a = crypto.createHash("sha256").update(given).digest();
    const b = crypto.createHash("sha256").update(expected).digest();
    return crypto.timingSafeEqual(a, b);
}

export type SendAudience = "STAFF" | "CUSTOMER";

export interface InternalSendRequest {
    tenantId: string;
    /** Tried in order; the first business whose WhatsApp number is connected sends. */
    businessIds: string[];
    to: string; // digits, international format
    text: string;
    audience: SendAudience;
}

export interface InternalSendResult {
    sent: boolean;
    businessId?: string;
    waMessageId?: string;
    reason?: "offline" | "not_allowed";
}
