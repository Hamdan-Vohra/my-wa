import { normalizeMessageContent, type WAMessage } from "@whiskeysockets/baileys";

/** Incoming WhatsApp message reduced to what the booking flow needs. */

export type InType = "TEXT" | "BUTTON_REPLY" | "LIST_REPLY" | "IMAGE" | "DOCUMENT" | "AUDIO" | "VIDEO" | "LOCATION" | "OTHER";

export interface Incoming {
    id: string;
    /** The chat (where replies go). For @lid chats with a known phone number, the phone JID. */
    jid: string;
    /** Phone digits when known (from the JID or Baileys' remoteJidAlt). */
    phone: string | null;
    pushName: string | null;
    fromMe: boolean;
    type: InType;
    /** Text, caption, or the id of a chosen button / list row. */
    text: string;
    /** For media the customer sends (payment proof). */
    media: { kind: "image" | "document"; mimetype?: string; fileName?: string; size?: number } | null;
}

const PN = "@s.whatsapp.net";

export function isDirectChat(jid: string | null | undefined): jid is string {
    return !!jid && (jid.endsWith(PN) || jid.endsWith("@lid"));
}

/** Parse a Baileys message; null for anything the flow ignores (groups, status, reactions, edits, protocol messages). */
export function parseIncoming(msg: WAMessage): Incoming | null {
    const key = msg.key;
    if (!key?.id || !isDirectChat(key.remoteJid)) return null;
    const c = normalizeMessageContent(msg.message);
    if (!c || c.protocolMessage || c.reactionMessage) return null;

    const alt = (key as { remoteJidAlt?: string }).remoteJidAlt;
    const jid = key.remoteJid.endsWith("@lid") && alt?.endsWith(PN) ? alt : key.remoteJid;
    const phone = jid.endsWith(PN) ? jid.split("@")[0].split(":")[0] : null;

    let type: InType = "OTHER";
    let text = "";
    let media: Incoming["media"] = null;

    if (c.conversation) {
        type = "TEXT";
        text = c.conversation;
    } else if (c.extendedTextMessage?.text) {
        type = "TEXT";
        text = c.extendedTextMessage.text;
    } else if (c.imageMessage) {
        type = "IMAGE";
        text = c.imageMessage.caption || "";
        media = { kind: "image", mimetype: c.imageMessage.mimetype || "image/jpeg", size: Number(c.imageMessage.fileLength || 0) };
    } else if (c.documentMessage) {
        type = "DOCUMENT";
        text = c.documentMessage.caption || "";
        media = {
            kind: "document",
            mimetype: c.documentMessage.mimetype || "application/octet-stream",
            fileName: c.documentMessage.fileName || undefined,
            size: Number(c.documentMessage.fileLength || 0),
        };
    } else if (c.documentWithCaptionMessage?.message?.documentMessage) {
        const d = c.documentWithCaptionMessage.message.documentMessage;
        type = "DOCUMENT";
        text = d.caption || "";
        media = { kind: "document", mimetype: d.mimetype || "application/octet-stream", fileName: d.fileName || undefined, size: Number(d.fileLength || 0) };
    } else if (c.buttonsResponseMessage) {
        type = "BUTTON_REPLY";
        text = c.buttonsResponseMessage.selectedButtonId || c.buttonsResponseMessage.selectedDisplayText || "";
    } else if (c.templateButtonReplyMessage) {
        type = "BUTTON_REPLY";
        text = c.templateButtonReplyMessage.selectedId || c.templateButtonReplyMessage.selectedDisplayText || "";
    } else if (c.listResponseMessage) {
        type = "LIST_REPLY";
        text = c.listResponseMessage.singleSelectReply?.selectedRowId || c.listResponseMessage.title || "";
    } else if (c.interactiveResponseMessage) {
        type = "BUTTON_REPLY";
        const nf = c.interactiveResponseMessage.nativeFlowResponseMessage;
        try {
            const p = JSON.parse(nf?.paramsJson || "{}");
            text = p.id || p.selected_id || p.display_text || "";
        } catch {
            text = "";
        }
        text ||= c.interactiveResponseMessage.body?.text || "";
    } else if (c.audioMessage) {
        type = "AUDIO";
    } else if (c.videoMessage) {
        type = "VIDEO";
        text = c.videoMessage.caption || "";
    } else if (c.locationMessage) {
        type = "LOCATION";
        text = `${c.locationMessage.degreesLatitude},${c.locationMessage.degreesLongitude}`;
    } else if (c.stickerMessage) {
        type = "OTHER";
    } else {
        return null;
    }

    return { id: key.id, jid, phone, pushName: msg.pushName || null, fromMe: !!key.fromMe, type, text: text.trim(), media };
}
