import type { Prisma } from "@/generated/business-tenant";
import type { TenantClient } from "../db/clients";

/** The tenant's own copy of each chat (D4): conversations and their messages, in the tenant DB. */

export const IDLE_MIN = 30; // a conversation ends after 30 min without messages
export const HANDOFF_MIN = 12 * 60; // the bot stays quiet for 12 h after a human takes over

export type ConvState =
    | "IDLE" | "CHOOSING_BUSINESS" | "CHOOSING_FACILITY" | "CHOOSING_DATE" | "CHOOSING_SLOT" | "CONFIRMING" | "AWAITING_PAYMENT" | "HUMAN_HANDOFF";

export interface ConvContext {
    facilityId?: string;
    date?: string;
    page?: number;
    offered?: string[]; // slot ids by menu number (1-based)
    bookingId?: string;
}

export interface Conv {
    id: string;
    state: ConvState;
    context: ConvContext;
}

const expiry = (state: ConvState, now: Date) => new Date(now.getTime() + (state === "HUMAN_HANDOFF" ? HANDOFF_MIN : IDLE_MIN) * 60_000);

/** The customer's open conversation with this business on this number, or a new one. */
export async function openConversation(db: TenantClient, businessId: string, customerId: string, waSessionId: string, now = new Date()): Promise<Conv> {
    const active = await db.conversation.findFirst({
        where: { businessId, customerId, waSessionId, expiresAt: { gt: now } },
        orderBy: { lastMessageAt: "desc" },
    });
    if (active) return { id: active.id, state: active.state, context: (active.context as ConvContext | null) ?? {} };
    const created = await db.conversation.create({
        data: { businessId, customerId, waSessionId, state: "IDLE", context: {}, expiresAt: expiry("IDLE", now), lastMessageAt: now },
    });
    return { id: created.id, state: "IDLE", context: {} };
}

/** Latest conversation (open or not) for messages the bot sends on its own (reminders, staff decisions). */
export async function latestConversation(db: TenantClient, businessId: string, customerId: string, waSessionId: string, now = new Date()) {
    const last = await db.conversation.findFirst({ where: { businessId, customerId, waSessionId }, orderBy: { lastMessageAt: "desc" } });
    if (last) return last.id;
    return (await db.conversation.create({ data: { businessId, customerId, waSessionId, state: "IDLE", context: {}, expiresAt: now, lastMessageAt: now } })).id;
}

export async function saveConversation(db: TenantClient, conv: Conv, now = new Date()) {
    await db.conversation.update({
        where: { id: conv.id },
        data: { state: conv.state, context: conv.context as Prisma.InputJsonValue, lastMessageAt: now, expiresAt: expiry(conv.state, now) },
    });
}

export interface LogInput {
    direction: "IN" | "OUT";
    sender: "CUSTOMER" | "BOT" | "STAFF";
    type?: "TEXT" | "BUTTON_REPLY" | "LIST_REPLY" | "IMAGE" | "DOCUMENT" | "AUDIO" | "VIDEO" | "LOCATION" | "OTHER";
    body?: string | null;
    waMessageId?: string | null;
    mediaPath?: string | null;
}

export async function logMessage(db: TenantClient, conversationId: string, m: LogInput) {
    return db.chatMessage.create({
        data: {
            conversationId,
            direction: m.direction,
            sender: m.sender,
            type: m.type ?? "TEXT",
            body: m.body ?? null,
            waMessageId: m.waMessageId ?? null,
            mediaPath: m.mediaPath ?? null,
        },
    });
}
