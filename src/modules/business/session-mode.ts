import path from "path";
import { readdir, unlink } from "fs/promises";
import { existsSync } from "fs";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { SESSION_MODE, type SessionMode } from "@/lib/session-access";
import { waManager } from "@/modules/whatsapp/manager";

const MEDIA_DIR = path.join(process.cwd(), "data", "media");

export interface PurgeSummary {
    messages: number;
    contacts: number;
    groups: number;
    labels: number;
    scheduledMessages: number;
    autoReplies: number;
    stories: number;
    webhooks: number;
    broadcastLogs: number;
    broadcastTemplates: number;
    mediaFiles: number;
}

/**
 * Delete every piece of raw WhatsApp data WA-AKG holds for a session
 * (messages, contacts, groups, labels, broadcasts, scheduled messages, auto-replies,
 * session webhooks + logs, media files). Auth state, bot config and session sharing are kept,
 * so the session stays logged in.
 */
export async function purgeSessionRawData(waSessionId: string): Promise<PurgeSummary> {
    const session = await prisma.session.findUnique({ where: { sessionId: waSessionId }, select: { id: true } });
    if (!session) throw new Error("Session not found");
    const dbId = session.id;
    const anyId = { in: [dbId, waSessionId] };

    const [messages, contacts, groups, labels, scheduledMessages, autoReplies, stories, webhooks, broadcastLogs, broadcastTemplates] =
        await prisma.$transaction([
            prisma.message.deleteMany({ where: { sessionId: dbId } }),
            prisma.contact.deleteMany({ where: { sessionId: dbId } }),
            prisma.group.deleteMany({ where: { sessionId: dbId } }),
            prisma.label.deleteMany({ where: { sessionId: anyId } }), // ChatLabel rows cascade
            prisma.scheduledMessage.deleteMany({ where: { sessionId: dbId } }),
            prisma.autoReply.deleteMany({ where: { sessionId: dbId } }),
            prisma.story.deleteMany({ where: { sessionId: dbId } }),
            prisma.webhook.deleteMany({ where: { sessionId: dbId } }), // WebhookLog rows cascade
            prisma.broadcastLog.deleteMany({ where: { sessionId: anyId } }), // recipients cascade
            prisma.broadcastTemplate.deleteMany({ where: { sessionId: anyId } }),
        ]);

    let mediaFiles = 0;
    if (existsSync(MEDIA_DIR)) {
        const prefix = `${waSessionId}-`;
        for (const name of await readdir(MEDIA_DIR)) {
            if (!name.startsWith(prefix)) continue;
            try {
                await unlink(path.join(MEDIA_DIR, name));
                mediaFiles++;
            } catch (e) {
                logger.warn("Business", `Could not delete media file ${name}`, e);
            }
        }
    }

    const summary: PurgeSummary = {
        messages: messages.count,
        contacts: contacts.count,
        groups: groups.count,
        labels: labels.count,
        scheduledMessages: scheduledMessages.count,
        autoReplies: autoReplies.count,
        stories: stories.count,
        webhooks: webhooks.count,
        broadcastLogs: broadcastLogs.count,
        broadcastTemplates: broadcastTemplates.count,
        mediaFiles,
    };
    logger.info("Business", `Purged raw data for session ${waSessionId}`, summary);
    return summary;
}

/**
 * Switch a session between PERSONAL and BUSINESS.
 * PERSONAL → BUSINESS: stop the socket, purge raw data, flip the mode, restart in business mode.
 * BUSINESS → PERSONAL: flip the mode and restart (normal syncing resumes from now on).
 */
export async function setSessionMode(waSessionId: string, mode: SessionMode): Promise<{ mode: SessionMode; purged: PurgeSummary | null }> {
    const session = await prisma.session.findUnique({ where: { sessionId: waSessionId }, select: { mode: true } });
    if (!session) throw new Error("Session not found");
    if (session.mode === mode) return { mode, purged: null };

    const wasRunning = !!waManager.getInstance(waSessionId);
    // Stop first so no new raw data is written while purging
    if (wasRunning) await waManager.stopSession(waSessionId);

    let purged: PurgeSummary | null = null;
    if (mode === SESSION_MODE.BUSINESS) {
        // Flip the mode first: if the purge fails part-way the session already refuses raw-data access
        await prisma.session.update({ where: { sessionId: waSessionId }, data: { mode } });
        purged = await purgeSessionRawData(waSessionId);
    } else {
        await prisma.session.update({ where: { sessionId: waSessionId }, data: { mode } });
    }

    if (wasRunning) {
        waManager.startSession(waSessionId).catch((e) => logger.error("Business", `Restart after mode change failed for ${waSessionId}`, e));
    }
    return { mode, purged };
}
