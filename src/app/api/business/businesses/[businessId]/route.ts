import { ok, readJson, superadminRoute } from "@/modules/business/api";
import { getBusinessDetail, updateBusiness } from "@/modules/business/editing";
import { BusinessError, firstIssue } from "@/modules/business/provisioning";
import { businessPatchSchema } from "@/modules/business/requests";

type P = { businessId: string };

/** GET /api/business/businesses/{businessId}: editable details, plus WhatsApp numbers it can move to. */
export const GET = superadminRoute<P>(async ({ params, user }) => ok(await getBusinessDetail(params.businessId, user.id)));

/**
 * PATCH /api/business/businesses/{businessId}: name, entry code, pause/resume, WhatsApp number, profile,
 * booking rules, courts, payment methods, staff. See businessPatchSchema for what is (not) editable.
 */
export const PATCH = superadminRoute<P>(async ({ request, params, user }) => {
    const parsed = businessPatchSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new BusinessError(firstIssue(parsed.error), 400);
    return ok(await updateBusiness(params.businessId, parsed.data, user.id), "Business updated");
});
