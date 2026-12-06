import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { SESSION_MODE } from "@/lib/session-access";
import type { Prisma } from "@/generated/business-control";
import { controlDb, tenantDb } from "./db/clients";
import {
    beginRun,
    createTenantRecord,
    dropTenant,
    isRunInProgress,
    runSteps,
    runTenantProvisioning,
    storedTenantSteps,
    tenantSteps,
    type Step,
} from "./db/provisioner";
import { setSessionMode } from "./session-mode";
import { addBusinessRequestSchema, createTenantRequestSchema, type AddBusinessRequest, type BusinessInput, type CreateTenantRequest } from "./requests";

export { addBusinessRequestSchema, createTenantRequestSchema, firstIssue } from "./requests";
import { seedSportsBooking } from "./types/sports-booking/seed";
import { syncBusinessSlots } from "./booking/engine";
import { invalidateSessionRuntime } from "./whatsapp/runtime";
import { syncPortalAccountsQuietly } from "./portal/accounts";

/*
 * Phase 3: "automate in one go" (docs/BUSINESS_AUTOMATION_PLAN.md §6).
 * Requests are validated and pre-checked synchronously; the run itself executes in the background
 * and the UI follows it through GET /api/business/runs/:id.
 */

/** Error with an HTTP status for the API layer. */
export class BusinessError extends Error {
    constructor(message: string, public status = 400) {
        super(message);
    }
}

// ───────────── WhatsApp sessions ─────────────

/**
 * Sessions a SUPERADMIN may link: their own sessions that are not linked to another tenant.
 * With tenantId, sessions already linked to that tenant are included (adding a business).
 */
export async function eligibleSessions(userId: string, tenantId?: string) {
    const own = await prisma.session.findMany({
        where: { userId },
        select: { sessionId: true, name: true, status: true, mode: true },
        orderBy: { createdAt: "asc" },
    });
    const links = await controlDb().tenantSession.findMany({
        where: { waSessionId: { in: own.map((s) => s.sessionId) } },
        select: { waSessionId: true, tenantId: true },
    });
    const linkedTo = new Map(links.map((l) => [l.waSessionId, l.tenantId]));
    return own
        .filter((s) => !linkedTo.has(s.sessionId) || linkedTo.get(s.sessionId) === tenantId)
        .map((s) => ({ ...s, linkedToThisTenant: linkedTo.get(s.sessionId) === tenantId && !!tenantId }));
}

async function assertSessionEligible(waSessionId: string, userId: string, tenantId?: string) {
    const ok = (await eligibleSessions(userId, tenantId)).some((s) => s.sessionId === waSessionId);
    if (!ok) throw new BusinessError("That WhatsApp session is not yours or already belongs to another tenant", 409);
}

// ───────────── steps ─────────────

interface Owner { name?: string; phone?: string }

/** link_session → create_business → seed_business. Every step is safe to run again. */
function businessSteps(tenantId: string, run: { id?: string }, b: BusinessInput, owner: Owner): Step[] {
    let businessId: string | undefined;
    const db = controlDb();

    return [
        {
            key: "link_session",
            run: async () => {
                const existing = await db.tenantSession.findUnique({ where: { waSessionId: b.waSessionId } });
                if (existing && existing.tenantId !== tenantId) throw new Error("This WhatsApp session already belongs to another tenant");
                if (!existing) {
                    const s = await prisma.session.findUnique({ where: { sessionId: b.waSessionId }, select: { name: true } });
                    if (!s) throw new Error("WhatsApp session not found");
                    await db.tenantSession.create({ data: { tenantId, waSessionId: b.waSessionId, label: s.name } });
                }
                const { purged } = await setSessionMode(b.waSessionId, SESSION_MODE.BUSINESS);
                if (!purged) return "already in business mode";
                return `business mode on; removed ${purged.messages} messages, ${purged.contacts} contacts, ${purged.groups} groups, ${purged.mediaFiles} media files`;
            },
        },
        {
            key: "create_business",
            run: async () => {
                const ts = await db.tenantSession.findUniqueOrThrow({ where: { waSessionId: b.waSessionId } });
                const clash = await db.business.findFirst({
                    where: { tenantSessionId: ts.id, entryCode: b.entryCode, NOT: { tenantId, slug: b.slug } },
                    select: { name: true },
                });
                if (clash) throw new Error(`Entry code ${b.entryCode} is already used by "${clash.name}" on this WhatsApp number`);
                const data = { tenantSessionId: ts.id, businessType: b.type, name: b.name, entryCode: b.entryCode };
                const business = await db.business.upsert({
                    where: { tenantId_slug: { tenantId, slug: b.slug } },
                    create: { tenantId, slug: b.slug, ...data },
                    update: data,
                });
                businessId = business.id;
                invalidateSessionRuntime(b.waSessionId);
                if (run.id) await db.provisioningRun.update({ where: { id: run.id }, data: { businessId } });
                return `${business.name} (${business.slug}), entry code ${business.entryCode}`;
            },
        },
        {
            key: "seed_business",
            run: async () => {
                if (!businessId) throw new Error("Business was not created");
                const seeded = await seedSportsBooking(await tenantDb(tenantId), {
                    businessId,
                    businessName: b.name,
                    phone: b.phone,
                    address: b.address,
                    city: b.city,
                    ownerName: owner.name,
                    ownerPhone: owner.phone,
                }, b.config);
                await syncPortalAccountsQuietly(tenantId); // owner can log in to the portal
                return seeded;
            },
        },
        {
            key: "generate_slots",
            run: async () => {
                if (!businessId) throw new Error("Business was not created");
                const { timezone } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
                const r = await syncBusinessSlots(await tenantDb(tenantId), businessId, timezone);
                return `${r.created} slots for the next ${b.config.maxAdvanceDays} days (${timezone})`;
            },
        },
    ];
}

/** Run in the background; failures are already recorded on the run/tenant. */
function inBackground(p: Promise<unknown>, what: string) {
    p.catch((e) => logger.error("Business", `${what} failed: ${e instanceof Error ? e.message : e}`));
}

// ───────────── public operations ─────────────

/** New tenant + its first business. Returns as soon as the run has started. */
export async function startCreateTenant(req: CreateTenantRequest, userId: string): Promise<{ tenantId: string; runId: string }> {
    const db = controlDb();
    if (await db.tenant.findUnique({ where: { slug: req.tenant.slug } })) {
        throw new BusinessError(`A tenant with slug "${req.tenant.slug}" already exists`, 409);
    }
    await assertSessionEligible(req.business.waSessionId, userId);

    const { tenantId, dbName, dbUser, password } = await createTenantRecord({ ...req.tenant, createdBy: userId });
    const run: { id?: string } = {};
    const steps = [
        ...tenantSteps(tenantId, dbName, dbUser, () => password),
        ...businessSteps(tenantId, run, req.business, { name: req.tenant.contactName, phone: req.tenant.contactPhone }),
    ];
    run.id = await beginRun(tenantId, "CREATE_TENANT", steps.map((s) => s.key), { input: req as Prisma.InputJsonValue });
    inBackground(runTenantProvisioning(tenantId, run.id, steps), `Tenant ${req.tenant.slug}`);
    return { tenantId, runId: run.id };
}

/** Add another business to an ACTIVE tenant. */
export async function startAddBusiness(tenantId: string, req: AddBusinessRequest, userId: string): Promise<{ runId: string }> {
    const db = controlDb();
    const tenant = await db.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new BusinessError("Tenant not found", 404);
    if (tenant.status !== "ACTIVE") throw new BusinessError(`Tenant is ${tenant.status}; only ACTIVE tenants can get new businesses`, 409);
    if (await db.business.findUnique({ where: { tenantId_slug: { tenantId, slug: req.business.slug } } })) {
        throw new BusinessError(`This tenant already has a business with slug "${req.business.slug}"`, 409);
    }
    await assertSessionEligible(req.business.waSessionId, userId, tenantId);
    const clash = await db.business.findFirst({
        where: { tenantId, entryCode: req.business.entryCode, tenantSession: { waSessionId: req.business.waSessionId } },
        select: { name: true },
    });
    if (clash) throw new BusinessError(`Entry code ${req.business.entryCode} is already used by "${clash.name}" on this WhatsApp number`, 409);

    const run: { id?: string } = {};
    const steps = businessSteps(tenantId, run, req.business, { name: tenant.contactName ?? undefined, phone: tenant.contactPhone ?? undefined });
    run.id = await beginRun(tenantId, "ADD_BUSINESS", steps.map((s) => s.key), { input: req as Prisma.InputJsonValue });
    inBackground(runSteps(run.id, tenantId, steps), `Add business ${req.business.slug}`);
    return { runId: run.id };
}

/**
 * Re-run the tenant's latest run if it failed (or was interrupted by a restart), with the data it was
 * started with. Completed steps are simply repeated; they are all idempotent.
 */
export async function retryLatestRun(tenantId: string): Promise<{ runId: string }> {
    const db = controlDb();
    const tenant = await db.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new BusinessError("Tenant not found", 404);
    if (isRunInProgress(tenantId)) throw new BusinessError("A run is already in progress for this tenant", 409);

    const last = await db.provisioningRun.findFirst({ where: { tenantId }, orderBy: { startedAt: "desc" } });
    if (last?.status === "RUNNING") {
        // Not running in this process: the server stopped mid-run
        await db.provisioningRun.update({ where: { id: last.id }, data: { status: "FAILED", finishedAt: new Date() } });
        await db.provisioningStep.updateMany({
            where: { runId: last.id, status: { in: ["RUNNING", "PENDING"] } },
            data: { status: "FAILED", message: "Interrupted (server stopped)" },
        });
        last.status = "FAILED";
    }
    if (tenant.status !== "FAILED" && tenant.status !== "PROVISIONING" && last?.status !== "FAILED") {
        throw new BusinessError("Nothing to retry: the last run did not fail", 409);
    }

    const run: { id?: string } = {};
    if (last?.kind === "ADD_BUSINESS") {
        const req = addBusinessRequestSchema.parse(last.input);
        const steps = businessSteps(tenantId, run, req.business, { name: tenant.contactName ?? undefined, phone: tenant.contactPhone ?? undefined });
        run.id = await beginRun(tenantId, "ADD_BUSINESS", steps.map((s) => s.key), { input: req as Prisma.InputJsonValue });
        inBackground(runSteps(run.id, tenantId, steps), `Retry add business ${req.business.slug}`);
        return { runId: run.id };
    }

    // CREATE_TENANT (from the wizard, with a business; or from the CLI, database only)
    const parsed = createTenantRequestSchema.safeParse(last?.input);
    const steps = [
        ...(await storedTenantSteps(tenantId)),
        ...(parsed.success
            ? businessSteps(tenantId, run, parsed.data.business, { name: tenant.contactName ?? undefined, phone: tenant.contactPhone ?? undefined })
            : []),
    ];
    run.id = await beginRun(tenantId, "CREATE_TENANT", steps.map((s) => s.key), parsed.success ? { input: parsed.data as Prisma.InputJsonValue } : {});
    inBackground(runTenantProvisioning(tenantId, run.id, steps), `Retry tenant ${tenant.slug}`);
    return { runId: run.id };
}

/**
 * Permanently delete a tenant (database, MySQL user, control rows).
 * With releaseSessions, its WhatsApp numbers go back to PERSONAL mode (they start collecting chats again).
 */
export async function deleteTenant(tenantId: string, releaseSessions: boolean) {
    const tenant = await controlDb().tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new BusinessError("Tenant not found", 404);
    if (isRunInProgress(tenantId)) throw new BusinessError("A run is in progress for this tenant", 409);

    const result = await dropTenant(tenantId);
    invalidateSessionRuntime();
    const released: string[] = [];
    if (releaseSessions) {
        for (const waSessionId of result.unlinkedSessions) {
            try {
                await setSessionMode(waSessionId, SESSION_MODE.PERSONAL);
                released.push(waSessionId);
            } catch (e) {
                logger.warn("Business", `Could not switch ${waSessionId} back to personal mode: ${e instanceof Error ? e.message : e}`);
            }
        }
    }
    return { ...result, released };
}
