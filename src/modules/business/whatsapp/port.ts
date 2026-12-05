import type { WAMessage } from "@whiskeysockets/baileys";

/**
 * What the booking bot needs from a WhatsApp connection. The router builds one from a Baileys socket;
 * tests use a fake. Every message the bot sends is registered *before* sending, so its echo
 * (messages.upsert with fromMe) is never mistaken for the owner typing on the phone.
 */
export interface WaPort {
    sessionId: string;
    /** This number's own JIDs (phone and LID), for the owner's "message yourself" chat. */
    ownJids(): string[];
    sendText(jid: string, text: string): Promise<string | null>;
    sendImage(jid: string, image: Buffer, caption: string, mimetype?: string): Promise<string | null>;
    downloadMedia(msg: WAMessage): Promise<Buffer | null>;
}

const SENT_TTL_MS = 10 * 60 * 1000;
const g = globalThis as unknown as { __bizBotSent?: Map<string, number> };

function sent(): Map<string, number> {
    g.__bizBotSent ??= new Map();
    return g.__bizBotSent;
}

export function markBotSent(id: string) {
    const m = sent();
    m.set(id, Date.now());
    if (m.size > 5000) {
        const cutoff = Date.now() - SENT_TTL_MS;
        for (const [k, t] of m) if (t < cutoff) m.delete(k);
    }
}

export function isBotSent(id: string): boolean {
    return sent().has(id);
}
