import { normalizePhone } from "@/modules/business/requests";
import { body, clientIp, fail, route } from "@portal/lib/http";
import { passwordLogin } from "@portal/lib/login";
import { allow } from "@portal/lib/rate-limit";
import { finishLogin } from "@portal/lib/finish-login";

/** POST /api/auth/password { phone, password } */
export const POST = route(async ({ request }) => {
    const b = await body(request);
    const phone = normalizePhone(String(b.phone ?? ""));
    const password = String(b.password ?? "");
    if (!phone || !password) return fail("Enter your phone number and password", 400);
    if (!allow(`pw-ip:${clientIp(request)}`, 20, 15 * 60_000)) return fail("Too many attempts. Try again in a few minutes.", 429);
    const accounts = await passwordLogin(phone, password);
    if (!accounts) return fail("Wrong phone number or password (or too many tries: wait 15 minutes)", 401);
    return finishLogin(request, accounts);
});
