import { body, clientIp, fail, ok, route } from "@portal/lib/http";
import { clearCookie, createSession, PENDING_COOKIE, readPending, secureCookies } from "@portal/lib/session";

/** POST /api/auth/select { accountId }: pick the client after a code/password check matched several. */
export const POST = route(async ({ request }) => {
    const accountId = String((await body(request)).accountId ?? "");
    const pending = readPending(request.cookies.get(PENDING_COOKIE)?.value);
    if (!pending || !pending.includes(accountId)) return fail("Your login expired. Please start again.", 401);
    const secure = secureCookies(request.headers);
    const c = await createSession(accountId, { ip: clientIp(request), userAgent: request.headers.get("user-agent"), secure });
    return ok({ next: "/" }, [c, clearCookie(PENDING_COOKIE, secure)]);
});
