import { INTERNAL_SECRET_HEADER, type InternalSendRequest, type InternalSendResult } from "@/modules/business/portal/internal";

/**
 * Send a WhatsApp message through WA-AKG's private endpoint (plan §19.1). The portal never holds a
 * WhatsApp connection itself. WA_AKG_INTERNAL_URL is reachable only inside the Docker network.
 */
export async function sendViaWaAkg(req: InternalSendRequest): Promise<InternalSendResult> {
    const base = process.env.WA_AKG_INTERNAL_URL;
    const secret = process.env.PORTAL_INTERNAL_SECRET;
    if (!base || !secret) throw new Error("WA_AKG_INTERNAL_URL / PORTAL_INTERNAL_SECRET are not set");
    const res = await fetch(new URL("/api/internal/business/send", base), {
        method: "POST",
        headers: { "Content-Type": "application/json", [INTERNAL_SECRET_HEADER]: secret },
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
    });
    if (!res.ok) throw new Error(`WA-AKG send failed: HTTP ${res.status}`);
    return (await res.json()) as InternalSendResult;
}
