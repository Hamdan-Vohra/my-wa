import { normalizePhone } from "@/modules/business/requests";
import { body, clientIp, fail, route } from "@portal/lib/http";
import { verifyCode } from "@portal/lib/login";
import { allow } from "@portal/lib/rate-limit";
import { finishLogin } from "@portal/lib/finish-login";

/** POST /api/auth/verify { phone, code } */
export const POST = route(async ({ request }) => {
    const b = await body(request);
    const phone = normalizePhone(String(b.phone ?? ""));
    const code = String(b.code ?? "").replace(/\s/g, "");
    if (!phone || !code) return fail("Enter the code from WhatsApp", 400);
    if (!allow(`verify-ip:${clientIp(request)}`, 20, 15 * 60_000)) return fail("Too many attempts. Try again in a few minutes.", 429);
    const accounts = await verifyCode(phone, code);
    if (!accounts) return fail("Wrong or expired code", 401);
    return finishLogin(request, accounts);
});
