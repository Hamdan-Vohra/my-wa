import { z } from "zod";
import { ok, readJson, superadminRoute } from "@/modules/business/api";
import { unlinkSession } from "@/modules/business/editing";
import { BusinessError, firstIssue } from "@/modules/business/provisioning";

type P = { tenantId: string; waSessionId: string };

const schema = z.object({ release: z.boolean().optional() });

/**
 * DELETE /api/business/tenants/{tenantId}/sessions/{waSessionId}  { release? }
 * Unlink a WhatsApp number no business uses any more; with release it goes back to personal mode.
 */
export const DELETE = superadminRoute<P>(async ({ request, params }) => {
    const parsed = schema.safeParse(await readJson(request));
    if (!parsed.success) throw new BusinessError(firstIssue(parsed.error), 400);
    return ok(await unlinkSession(params.tenantId, params.waSessionId, parsed.data.release === true), "WhatsApp number unlinked");
});
