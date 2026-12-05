import { ok, readJson, superadminRoute } from "@/modules/business/api";
import { addBusinessRequestSchema, BusinessError, firstIssue, startAddBusiness } from "@/modules/business/provisioning";

/** POST /api/business/tenants/{tenantId}/businesses: add a business to an ACTIVE tenant. 202 { runId }. */
export const POST = superadminRoute<{ tenantId: string }>(async ({ request, user, params }) => {
    const parsed = addBusinessRequestSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new BusinessError(firstIssue(parsed.error), 400);
    return ok(await startAddBusiness(params.tenantId, parsed.data, user.id), "Provisioning started", 202);
});
