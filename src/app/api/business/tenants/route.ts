import { controlDb } from "@/modules/business/db/clients";
import { ok, readJson, superadminRoute } from "@/modules/business/api";
import { BusinessError, createTenantRequestSchema, firstIssue, startCreateTenant } from "@/modules/business/provisioning";

/** GET /api/business/tenants: all tenants with counts and their latest run. SUPERADMIN only. */
export const GET = superadminRoute(async () => {
    const tenants = await controlDb().tenant.findMany({
        orderBy: { createdAt: "desc" },
        omit: { dbPasswordEnc: true },
        include: {
            _count: { select: { sessions: true, businesses: true } },
            runs: { orderBy: { startedAt: "desc" }, take: 1, select: { id: true, kind: true, status: true, startedAt: true } },
        },
    });
    return ok(tenants.map(({ runs, ...t }) => ({ ...t, lastRun: runs[0] ?? null })));
});

/**
 * POST /api/business/tenants: create a tenant + its first business and start provisioning.
 * Responds 202 with { tenantId, runId }; follow progress at GET /api/business/runs/{runId}.
 */
export const POST = superadminRoute(async ({ request, user }) => {
    const parsed = createTenantRequestSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new BusinessError(firstIssue(parsed.error), 400);
    return ok(await startCreateTenant(parsed.data, user.id), "Provisioning started", 202);
});
