import type { WASocket } from "@whiskeysockets/baileys";
import { logger } from "@/lib/logger";

/**
 * Message pipeline for BUSINESS-mode sessions.
 *
 * Privacy contract (docs/BUSINESS_AUTOMATION_PLAN.md §5.2): nothing from a business
 * session is written to the main wa_akg database (no Message / Contact / Group rows),
 * no generic webhooks fire, and no raw data is emitted to socket.io rooms.
 *
 * Phase 5 will route each 1:1 message to the right business of the tenant and store
 * the conversation (customer messages, bot replies and the owner's own replies sent
 * from the phone) in the tenant's database. Until then incoming messages are ignored.
 */
export function bindBusinessRouter(sock: WASocket, sessionId: string) {
    sock.ev.on("messages.upsert", async ({ messages, type }) => {
        if (type !== "notify") return;
        const direct = messages.filter((m) => m.key.remoteJid?.endsWith("@s.whatsapp.net") || m.key.remoteJid?.endsWith("@lid"));
        if (direct.length > 0) {
            logger.debug("Business", `Session ${sessionId}: ${direct.length} message(s) received; business routing not enabled yet`);
        }
    });
}
