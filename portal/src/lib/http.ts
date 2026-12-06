import { NextResponse, type NextRequest } from "next/server";
import { logger } from "@/lib/logger";
import { loadPortalUser, type PortalUser } from "./auth";
import { SESSION_COOKIE, type CookieSpec } from "./session";

export class PortalError extends Error {
    constructor(message: string, public status = 400) {
        super(message);
    }
}

export const ok = (data: unknown, cookies: CookieSpec[] = []) => {
    const res = NextResponse.json({ status: true, data });
    for (const c of cookies) res.cookies.set(c.name, c.value, c.options);
    return res;
};
export const fail = (message: string, status: number) => NextResponse.json({ status: false, message }, { status });

/** Mutating requests must come from this site (with SameSite=Lax cookies this blocks cross-site posts). */
function sameOrigin(request: NextRequest): boolean {
    const origin = request.headers.get("origin");
    if (!origin) return false;
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    try {
        return new URL(origin).host === host;
    } catch {
        return false;
    }
}

export const clientIp = (request: NextRequest) =>
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown";

type Ctx<P> = { request: NextRequest; params: P };

/** Route wrapper: origin check on writes, PortalError → status, everything else → 500. */
export function route<P = Record<string, string>>(handler: (ctx: Ctx<P>) => Promise<Response>) {
    return async (request: NextRequest, { params }: { params: Promise<P> }) => {
        try {
            if (request.method !== "GET" && request.method !== "HEAD" && !sameOrigin(request)) return fail("Forbidden", 403);
            return await handler({ request, params: await params });
        } catch (e) {
            if (e instanceof PortalError) return fail(e.message, e.status);
            logger.error("Portal", `${request.method} ${request.nextUrl.pathname} failed`, e);
            return fail("Something went wrong", 500);
        }
    };
}

/** Same, for logged-in users only. */
export function authed<P = Record<string, string>>(handler: (ctx: Ctx<P> & { user: PortalUser }) => Promise<Response>) {
    return route<P>(async (ctx) => {
        const user = await loadPortalUser(ctx.request.cookies.get(SESSION_COOKIE)?.value);
        if (!user) return fail("Please log in", 401);
        return handler({ ...ctx, user });
    });
}

export async function body(request: NextRequest): Promise<Record<string, unknown>> {
    try {
        const b = await request.json();
        return b && typeof b === "object" ? b : {};
    } catch {
        throw new PortalError("Body must be JSON", 400);
    }
}
