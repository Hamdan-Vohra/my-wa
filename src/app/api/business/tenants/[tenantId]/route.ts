import { invalidateSessionRuntime } from "@/modules/business/whatsapp/runtime";
import { z } from "zod";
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

const patchSchema = z.object({
    status: z.enum(["ACTIVE", "PAUSED"]).optional(),
    name: z.string().trim().min(2).max(120).optional(),
    contactName: z.string().trim().max(120).nullable().optional(),
    contactPhone: z.string().trim().max(32).nullable().optional(),
    contactEmail: z.union([z.literal(""), z.email().max(191)]).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
});

/** PATCH /api/business/tenants/{tenantId}: pause / resume, edit name and contact details. */
export const PATCH = superadminRoute<P>(async ({ request, params }) => {
    const parsed = patchSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new BusinessError(firstIssue(parsed.error), 400);
    const tenant = await controlDb().tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) throw new BusinessError("Tenant not found", 404);
    const { status, contactEmail, ...rest } = parsed.data;
    if (status && tenant.status !== "ACTIVE" && tenant.status !== "PAUSED") {
        throw new BusinessError(`A ${tenant.status} tenant can't be paused or resumed`, 409);
    }
    const updated = await controlDb().tenant.update({
        where: { id: tenant.id },
        data: { ...rest, ...(status ? { status } : {}), ...(contactEmail !== undefined ? { contactEmail: contactEmail || null } : {}) },
        omit: { dbPasswordEnc: true },
    });
    invalidateSessionRuntime(); // bot picks up pause/resume immediately
    return ok(updated, "Tenant updated");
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
