import { authed, body, fail, ok } from "@portal/lib/http";
import { checkPassword, PASSWORD_RULE, setPassword, validPassword } from "@portal/lib/login";

/** POST /api/account/password { current?, next }: set a password (fallback when the bot number is offline) or change it. */
export const POST = authed(async ({ request, user }) => {
    const b = await body(request);
    const next = String(b.next ?? "");
    if (!validPassword(next)) return fail(`Password: ${PASSWORD_RULE.toLowerCase()} (max 72)`, 400);
    if (user.hasPassword && !(await checkPassword(user.accountId, String(b.current ?? "")))) return fail("Current password is wrong", 401);
    await setPassword(user.accountId, next);
    return ok({ hasPassword: true });
});
