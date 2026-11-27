import { prisma } from "./prisma";

// Role hierarchy for permission checks
export const ROLE_HIERARCHY = {
    SUPERADMIN: 3,
    STAFF: 2,
    USER: 1
} as const;

export type Role = keyof typeof ROLE_HIERARCHY;

/**
 * Check if user has required role level
 */
export function hasRole(userRole: string, requiredRole: Role): boolean {
    const userLevel = ROLE_HIERARCHY[userRole as Role] || 0;
    const requiredLevel = ROLE_HIERARCHY[requiredRole] || 0;
    return userLevel >= requiredLevel;
}

/**
 * Check if user is admin (SUPERADMIN or has admin privileges)
 */
export function isAdmin(userRole: string): boolean {
    return userRole === "SUPERADMIN";
}

/**
 * Check if user can access a session
 * - SUPERADMIN can access all sessions
 * - Other users can access their own sessions OR sessions shared with them
 */
export async function canAccessSession(userId: string, userRole: string, sessionId: string): Promise<boolean> {
    if (isAdmin(userRole)) {
        return true;
    }

    // Check if session belongs to user (ownership)
    const session = await prisma.session.findFirst({
        where: {
            OR: [
                { id: sessionId, userId },
                { sessionId: sessionId, userId }
            ]
        }
    });

    if (session) return true;

    // Check if user has shared access
    const dbSession = await prisma.session.findFirst({
        where: {
            OR: [
                { id: sessionId },
                { sessionId: sessionId }
            ]
        },
        select: { id: true }
    });

    if (!dbSession) return false;

    const sharedAccess = await prisma.sessionAccess.findUnique({
        where: {
            sessionId_userId: {
                sessionId: dbSession.id,
                userId
            }
        }
    });

    return !!sharedAccess;
}

export const SESSION_MODE = {
    PERSONAL: "PERSONAL",
    BUSINESS: "BUSINESS",
} as const;

export type SessionMode = typeof SESSION_MODE[keyof typeof SESSION_MODE];

async function findSessionForAccess(sessionId: string) {
    return prisma.session.findFirst({
        where: { OR: [{ id: sessionId }, { sessionId }] },
        select: { id: true, userId: true, mode: true },
    });
}

async function isOwnerOrShared(userId: string, session: { id: string; userId: string }): Promise<boolean> {
    if (session.userId === userId) return true;
    const shared = await prisma.sessionAccess.findUnique({
        where: { sessionId_userId: { sessionId: session.id, userId } },
        select: { id: true },
    });
    return !!shared;
}

/**
 * Raw WhatsApp data: chats, messages, contacts, groups, labels, media, broadcast,
 * scheduled messages, webhook logs, sending to arbitrary JIDs.
 * - BUSINESS sessions: denied for everyone (tenant data lives only in the tenant DB).
 * - PERSONAL sessions: owner or shared users only. SUPERADMIN has NO bypass here.
 */
export async function canReadSessionData(userId: string, _userRole: string, sessionId: string): Promise<boolean> {
    const session = await findSessionForAccess(sessionId);
    if (!session || session.mode === SESSION_MODE.BUSINESS) return false;
    return isOwnerOrShared(userId, session);
}

/**
 * Generic messaging automation (auto-replies): disabled on BUSINESS sessions,
 * otherwise the normal session access rules apply (SUPERADMIN included).
 */
export async function canUseSessionMessaging(userId: string, userRole: string, sessionId: string): Promise<boolean> {
    const session = await findSessionForAccess(sessionId);
    if (!session || session.mode === SESSION_MODE.BUSINESS) return false;
    if (isAdmin(userRole)) return true;
    return isOwnerOrShared(userId, session);
}

export async function getSessionMode(sessionId: string): Promise<SessionMode | null> {
    const session = await findSessionForAccess(sessionId);
    return (session?.mode as SessionMode) ?? null;
}

/**
 * Check if user is the actual owner of a session (not just shared access)
 * Used for protecting management endpoints (e.g. granting/revoking access)
 */
export async function isSessionOwner(userId: string, userRole: string, sessionId: string): Promise<boolean> {
    if (isAdmin(userRole)) {
        return true;
    }

    const session = await prisma.session.findFirst({
        where: {
            OR: [
                { id: sessionId, userId },
                { sessionId: sessionId, userId }
            ]
        }
    });

    return !!session;
}

/**
 * Get sessions that user can access
 * - SUPERADMIN sees all
 * - Others see only their own + shared
 */
export async function getAccessibleSessions(userId: string, userRole: string) {
    const sessions = await listAccessibleSessions(userId, userRole);
    if (sessions.length === 0) return sessions;
    // Which of these sessions may this user read raw WhatsApp data from (see canReadSessionData)?
    const shared = await prisma.sessionAccess.findMany({ where: { userId }, select: { sessionId: true } });
    const sharedIds = new Set(shared.map((a) => a.sessionId));
    return sessions.map((s) => ({
        ...s,
        canReadData: s.mode !== SESSION_MODE.BUSINESS && (s.userId === userId || sharedIds.has(s.id)),
    }));
}

async function listAccessibleSessions(userId: string, userRole: string) {
    if (isAdmin(userRole)) {
        return prisma.session.findMany({
            orderBy: { createdAt: 'desc' },
            include: {
                user: {
                    select: {
                        name: true,
                        email: true
                    }
                },
                botConfig: true,
                webhooks: true,
                _count: {
                    select: {
                        contacts: true,
                        messages: true,
                        groups: true,
                        autoReplies: true,
                        scheduledMessages: true
                    }
                }
            }
        });
    }

    // Get sessions owned by user + sessions shared with user
    const [ownedSessions, sharedAccess] = await Promise.all([
        prisma.session.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            include: {
                user: {
                    select: {
                        name: true,
                        email: true
                    }
                },
                botConfig: true,
                webhooks: true,
                _count: {
                    select: {
                        contacts: true,
                        messages: true,
                        groups: true,
                        autoReplies: true,
                        scheduledMessages: true
                    }
                }
            }
        }),
        prisma.sessionAccess.findMany({
            where: { userId },
            select: { sessionId: true }
        })
    ]);

    if (sharedAccess.length === 0) return ownedSessions;

    const sharedSessionIds = sharedAccess.map(a => a.sessionId);
    const ownedIds = new Set(ownedSessions.map(s => s.id));
    const missingIds = sharedSessionIds.filter(id => !ownedIds.has(id));

    if (missingIds.length === 0) return ownedSessions;

    const sharedSessions = await prisma.session.findMany({
        where: { id: { in: missingIds } },
        orderBy: { createdAt: 'desc' },
        include: {
            user: {
                select: {
                    name: true,
                    email: true
                }
            },
            botConfig: true,
            webhooks: true,
            _count: {
                select: {
                    contacts: true,
                    messages: true,
                    groups: true,
                    autoReplies: true,
                    scheduledMessages: true
                }
            }
        }
    });

    const sanitizedShared = sharedSessions.map(session => ({
        ...session,
        webhooks: (session.webhooks || []).map((wh: any) => {
            const { secret, ...safeWh } = wh;
            return safeWh;
        })
    }));

    return [...ownedSessions, ...sanitizedShared];
}
