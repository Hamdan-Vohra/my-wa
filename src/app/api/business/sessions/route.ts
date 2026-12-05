import { ok, superadminRoute } from "@/modules/business/api";
import { eligibleSessions } from "@/modules/business/provisioning";

/**
 * GET /api/business/sessions[?tenantId=]: WhatsApp sessions the current SUPERADMIN can link to a business
 * (their own, not linked to another tenant).
 */
export const GET = superadminRoute(async ({ request, user }) =>
    ok(await eligibleSessions(user.id, request.nextUrl.searchParams.get("tenantId") ?? undefined))
);
