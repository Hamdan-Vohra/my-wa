import { z } from "zod";
import { updateTenant } from "@/modules/business/editing";
import { tenantPatchSchema } from "@/modules/business/requests";
import { prisma } from "@/lib/prisma";
import { controlDb } from "@/modules/business/db/clients";
import { isRunInProgress } from "@/modules/business/db/provisioner";
import { ok, readJson, superadminRoute } from "@/modules/business/api";
import { BusinessError, deleteTenant, firstIssue } from "@/modules/business/provisioning";

type P = { tenantId: string };

async function findTenant(tenantId: string) {
    const tenant = await controlDb().tenant.findUnique({
        where: { id: tenantId },
        omit: { dbPasswordEnc: true },
        include: {
            sessions: { orderBy: { createdAt: "asc" } },
            businesses: { orderBy: { createdAt: "asc" }, include: { tenantSession: { select: { waSessionId: true } } } },
            runs: { orderBy: { startedAt: "desc" }, take: 10, include: { steps: { orderBy: { position: "asc" } } } },
        },
    });
    if (!tenant) throw new BusinessError("Tenant not found", 404);
    return tenant;
}

/** GET /api/business/tenants/{tenantId}: tenant, linked WhatsApp sessions, businesses, last 10 runs. */
export const GET = superadminRoute<P>(async ({ params }) => {
    const tenant = await findTenant(params.tenantId);
    const wa = await prisma.session.findMany({
        where: { sessionId: { in: tenant.sessions.map((s) => s.waSessionId) } },
        select: { sessionId: true, name: true, status: true, mode: true },
    });
    const waById = new Map(wa.map((s) => [s.sessionId, s]));
    return ok({
        ...tenant,
        inProgress: isRunInProgress(tenant.id),
        sessions: tenant.sessions.map((s) => ({ ...s, wa: waById.get(s.waSessionId) ?? null })),
    });
});

/**
 * PATCH /api/business/tenants/{tenantId}: pause / resume, edit client name and contact details.
 * The OWNER entry in each business's staff list follows the contact name/phone unless syncOwner is false.
 */
export const PATCH = superadminRoute<P>(async ({ request, params }) => {
    const parsed = tenantPatchSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new BusinessError(firstIssue(parsed.error), 400);
    const r = await updateTenant(params.tenantId, parsed.data);
    return ok({ ...r.tenant, owner: r.owner }, "Tenant updated");
});

const deleteSchema = z.object({ confirmSlug: z.string(), releaseSessions: z.boolean().optional() });

/**
 * DELETE /api/business/tenants/{tenantId}  { confirmSlug, releaseSessions? }
 * Permanently drops the tenant database and MySQL user. confirmSlug must equal the tenant slug.
 */
export const DELETE = superadminRoute<P>(async ({ request, params }) => {
    const parsed = deleteSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new BusinessError(firstIssue(parsed.error), 400);
    const tenant = await controlDb().tenant.findUnique({ where: { id: params.tenantId }, select: { slug: true } });
    if (!tenant) throw new BusinessError("Tenant not found", 404);
    if (parsed.data.confirmSlug !== tenant.slug) throw new BusinessError("Type the tenant slug exactly to confirm", 400);
    return ok(await deleteTenant(params.tenantId, parsed.data.releaseSessions === true), "Tenant deleted");
});
