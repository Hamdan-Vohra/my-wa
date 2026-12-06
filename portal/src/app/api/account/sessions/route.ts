import { controlDb } from "@/modules/business/db/clients";
import { authed, body, fail, ok } from "@portal/lib/http";

/** GET: this account's sessions (devices). DELETE { id }: log one out (not the current one; use logout). */
export const GET = authed(async ({ user }) => {
    const rows = await controlDb().portalSession.findMany({
        where: { accountId: user.accountId, expiresAt: { gt: new Date() } },
        orderBy: { lastSeenAt: "desc" },
        select: { id: true, createdAt: true, lastSeenAt: true, ip: true, userAgent: true },
    });
    return ok(rows.map((r) => ({ ...r, current: r.id === user.sessionId })));
});

export const DELETE = authed(async ({ request, user }) => {
    const id = String((await body(request)).id ?? "");
    if (!id || id === user.sessionId) return fail("Use Log out for this device", 400);
    const r = await controlDb().portalSession.deleteMany({ where: { id, accountId: user.accountId } });
    return r.count ? ok({ removed: true }) : fail("Session not found", 404);
});
