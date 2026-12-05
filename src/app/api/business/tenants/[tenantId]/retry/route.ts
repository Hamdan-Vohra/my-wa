import { ok, superadminRoute } from "@/modules/business/api";
import { retryLatestRun } from "@/modules/business/provisioning";

/** POST /api/business/tenants/{tenantId}/retry: re-run the tenant's latest failed run. 202 { runId }. */
export const POST = superadminRoute<{ tenantId: string }>(async ({ params }) =>
    ok(await retryLatestRun(params.tenantId), "Retry started", 202)
);
