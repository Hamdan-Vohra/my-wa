import { controlDb } from "@/modules/business/db/clients";
import { body, ok, route } from "@portal/lib/http";
import { clearCookie, deleteSession, findSession, SESSION_COOKIE, secureCookies } from "@portal/lib/session";

/** POST /api/auth/logout { all? }: end this session, or every session of the account. */
export const POST = route(async ({ request }) => {
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    const all = (await body(request).catch((): Record<string, unknown> => ({}))).all === true;
    if (all) {
        const s = await findSession(token);
        if (s) await controlDb().portalSession.deleteMany({ where: { accountId: s.accountId } });
    } else {
        await deleteSession(token);
    }
    return ok({ next: "/login" }, [clearCookie(SESSION_COOKIE, secureCookies(request.headers))]);
});
