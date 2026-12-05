import { downloadMediaMessage, generateMessageIDV2, jidNormalizedUser, type WASocket } from "@whiskeysockets/baileys";
import pino from "pino";
import { logger } from "@/lib/logger";
import { handleBusinessMessage } from "./whatsapp/handler";
import { markBotSent, type WaPort } from "./whatsapp/port";

/**
 * Message pipeline for BUSINESS-mode sessions.
 *
 * Privacy contract (docs/BUSINESS_AUTOMATION_PLAN.md §5.2): nothing from a business session is written
 * to the main wa_akg database (no Message / Contact / Group rows), no generic webhooks fire, and no raw
 * data is emitted to socket.io rooms. 1:1 messages go to the booking bot, which stores the conversation
 * (customer messages, bot replies, and the owner's own replies from the phone) in the tenant's database.
 */

const silent = pino({ level: "silent" });

/** WaPort over a live Baileys socket. Bot messages get their id up front so their echo is recognised. */
export function socketPort(sock: WASocket, sessionId: string): WaPort {
    const send = async (jid: string, content: Parameters<WASocket["sendMessage"]>[1]) => {
        const messageId = generateMessageIDV2(sock.user?.id);
        markBotSent(messageId);
        const sent = await sock.sendMessage(jid, content, { messageId });
        return sent?.key?.id ?? messageId;
    };
    return {
        sessionId,
        ownJids: () => [sock.user?.id, sock.user?.lid].filter((j): j is string => !!j).map((j) => jidNormalizedUser(j)),
        sendText: (jid, text) => send(jid, { text }),
        sendImage: (jid, buffer, caption, mimetype) =>
            mimetype && !mimetype.startsWith("image/")
                ? send(jid, { document: buffer, mimetype, fileName: "payment-proof", caption })
                : send(jid, { image: buffer, caption, mimetype }),
        downloadMedia: async (msg) =>
            (await downloadMediaMessage(msg, "buffer", {}, { logger: silent, reuploadRequest: sock.updateMediaMessage })) as Buffer,
    };
}

export function bindBusinessRouter(sock: WASocket, sessionId: string) {
    const port = socketPort(sock, sessionId);
    sock.ev.on("messages.upsert", ({ messages, type }) => {
        // "notify" = new messages; "append" also carries messages typed on the phone itself
        if (type !== "notify" && type !== "append") return;
        for (const m of messages) {
            if (type === "append" && !m.key?.fromMe) continue;
            void handleBusinessMessage(port, m);
        }
    });
    logger.debug("Business", `Booking bot attached to session ${sessionId}`);
}
