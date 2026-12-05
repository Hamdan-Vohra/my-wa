import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser, isAdmin } from "@/lib/api-auth";
import { logger } from "@/lib/logger";
import { BusinessError } from "./provisioning";

type SuperadminUser = NonNullable<Awaited<ReturnType<typeof getAuthenticatedUser>>>;

export const ok = (data: unknown, message = "OK", status = 200) => NextResponse.json({ status: true, message, data }, { status });
export const fail = (message: string, status: number) => NextResponse.json({ status: false, message, error: message }, { status });

/**
 * Every /api/business route: SUPERADMIN only (plan D5). Maps BusinessError to its status
 * and hides unexpected errors behind a generic 500.
 */
export function superadminRoute<P>(
    handler: (ctx: { request: NextRequest; user: SuperadminUser; params: P }) => Promise<Response>
) {
    return async (request: NextRequest, { params }: { params: Promise<P> }) => {
        try {
            const user = await getAuthenticatedUser(request);
            if (!user) return fail("Unauthorized", 401);
            if (!isAdmin(user.role)) return fail("Forbidden - SUPERADMIN only", 403);
            return await handler({ request, user, params: await params });
        } catch (e) {
            if (e instanceof BusinessError) return fail(e.message, e.status);
            if (e instanceof Error && "code" in e && e.code === "P2002") return fail("Already exists (duplicate value)", 409);
            logger.error("Business", `API ${request.method} ${request.nextUrl.pathname} failed`, e);
            return fail("Internal error", 500);
        }
    };
}

export async function readJson(request: NextRequest): Promise<unknown> {
    try {
        return await request.json();
    } catch {
        throw new BusinessError("Body must be JSON", 400);
    }
}
