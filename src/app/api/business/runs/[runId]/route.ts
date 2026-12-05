import { controlDb } from "@/modules/business/db/clients";
import { ok, superadminRoute } from "@/modules/business/api";
import { BusinessError } from "@/modules/business/provisioning";

/** GET /api/business/runs/{runId}: run status and its steps in order (the wizard polls this). */
export const GET = superadminRoute<{ runId: string }>(async ({ params }) => {
    const run = await controlDb().provisioningRun.findUnique({
        where: { id: params.runId },
        omit: { input: true },
        include: {
            steps: { orderBy: { position: "asc" } },
            tenant: { select: { id: true, slug: true, name: true, status: true, lastError: true } },
        },
    });
    if (!run) throw new BusinessError("Run not found", 404);
    return ok(run);
});
