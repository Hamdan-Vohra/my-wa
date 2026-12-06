import { normalizePhone } from "@/modules/business/requests";
import { logger } from "@/lib/logger";
import { body, clientIp, fail, ok, route } from "@portal/lib/http";
import { requestCode } from "@portal/lib/login";
import { allow } from "@portal/lib/rate-limit";

/** POST /api/auth/code { phone }: send a login code on WhatsApp. Same answer whether or not the phone is registered. */
export const POST = route(async ({ request }) => {
    const phone = normalizePhone(String((await body(request)).phone ?? ""));
    if (!phone) return fail("Enter your WhatsApp number with country code, e.g. +923001234567", 400);
    if (!allow(`code-ip:${clientIp(request)}`, 10, 15 * 60_000)) return fail("Too many requests. Try again in a few minutes.", 429);
    const result = await requestCode(phone);
    if (result !== "sent") logger.info("Portal", `Login code for …${phone.slice(-4)}: ${result}`);
    return ok({ phone });
});
