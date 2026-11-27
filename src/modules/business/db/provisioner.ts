import crypto from "crypto";
import { encryptData, decryptData } from "@/lib/crypto";
import { logger } from "@/lib/logger";
import { controlDb, evictTenantClient, tenantDb, withAdmin } from "./clients";
import { assertIdentifier, controlDbName, tenantNames, tenantUserHost } from "./config";
import { applyMigrations, latestVersion } from "./migrator";

/*
 * Provisioning for Business Automation databases (docs/BUSINESS_AUTOMATION_PLAN.md §2, §6).
 * Every step is idempotent, so a failed run can simply be run again (retryTenant).
 */

// ───────────── control plane ─────────────

export async function ensureControlPlane(): Promise<{ version: number; applied: string[] }> {
    const db = controlDbName();
    await withAdmin((admin) =>
        admin.$executeRawUnsafe(`CREATE DATABASE IF NOT EXISTS \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    );
    const result = await withAdmin((admin) => applyMigrations(admin, "control"), db);
    if (result.applied.length) logger.info("Business", `Control plane migrated: ${result.applied.join(", ")}`);
    return result;
}

// ───────────── run / step logging ─────────────

type RunKind = "CREATE_TENANT" | "ADD_BUSINESS" | "MIGRATE" | "DROP_TENANT";
interface Step { key: string; run: () => Promise<string | void> }

const running = new Set<string>();

async function executeRun(tenantId: string, kind: RunKind, steps: Step[], businessId?: string): Promise<string> {
    if (running.has(tenantId)) throw new Error("Another provisioning run is already in progress for this tenant");
    running.add(tenantId);
    const db = controlDb();
    const run = await db.provisioningRun.create({
        data: {
            tenantId,
            businessId,
            kind,
            status: "RUNNING",
            steps: { create: steps.map((s) => ({ stepKey: s.key })) },
        },
    });
    try {
        for (const step of steps) {
            await db.provisioningStep.update({
                where: { runId_stepKey: { runId: run.id, stepKey: step.key } },
                data: { status: "RUNNING", at: new Date() },
            });
            try {
                const message = await step.run();
                await db.provisioningStep.update({
                    where: { runId_stepKey: { runId: run.id, stepKey: step.key } },
                    data: { status: "OK", message: message || null, at: new Date() },
                });
            } catch (e) {
                const message = e instanceof Error ? e.message : String(e);
                await db.provisioningStep.update({
                    where: { runId_stepKey: { runId: run.id, stepKey: step.key } },
                    data: { status: "FAILED", message, at: new Date() },
                });
                throw e;
            }
        }
        await db.provisioningRun.update({ where: { id: run.id }, data: { status: "OK", finishedAt: new Date() } });
        return run.id;
    } catch (e) {
        await db.provisioningRun.update({ where: { id: run.id }, data: { status: "FAILED", finishedAt: new Date() } }).catch(() => {});
        throw e;
    } finally {
        running.delete(tenantId);
    }
}

// ───────────── tenant lifecycle ─────────────

export interface CreateTenantInput {
    slug: string;
    name: string;
    createdBy: string;
    timezone?: string;
    currency?: string;
    contactName?: string;
    contactPhone?: string;
    contactEmail?: string;
    notes?: string;
}

function newDbPassword(): string {
    return crypto.randomBytes(24).toString("base64url"); // 32 chars of [A-Za-z0-9_-]
}

function assertPassword(pw: string): void {
    // Inlined into CREATE/ALTER USER (MySQL does not accept placeholders there)
    if (!/^[A-Za-z0-9_-]{24,64}$/.test(pw)) throw new Error("Refusing unexpected tenant DB password format");
}

function tenantSteps(tenantId: string, dbName: string, dbUser: string, getPassword: () => string): Step[] {
    assertIdentifier(dbName, "database name");
    assertIdentifier(dbUser, "database user");
    const host = tenantUserHost();
    return [
        {
            key: "create_database",
            run: async () => {
                await withAdmin((a) =>
                    a.$executeRawUnsafe(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
                );
                return dbName;
            },
        },
        {
            key: "create_db_user",
            run: async () => {
                const pw = getPassword();
                assertPassword(pw);
                await withAdmin(async (a) => {
                    await a.$executeRawUnsafe(`CREATE USER IF NOT EXISTS '${dbUser}'@'${host}' IDENTIFIED BY '${pw}'`);
                    await a.$executeRawUnsafe(`ALTER USER '${dbUser}'@'${host}' IDENTIFIED BY '${pw}'`); // keep in sync on retry
                    await a.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${dbName}\`.* TO '${dbUser}'@'${host}'`);
                });
                return `${dbUser}@${host} (DML only on ${dbName})`;
            },
        },
        {
            key: "apply_migrations",
            run: async () => {
                const { version, applied } = await withAdmin((a) => applyMigrations(a, "tenant"), dbName);
                await controlDb().tenant.update({ where: { id: tenantId }, data: { schemaVersion: version } });
                return applied.length ? `applied ${applied.join(", ")}` : `up to date (v${version})`;
            },
        },
        {
            key: "verify_tenant_access",
            run: async () => {
                await evictTenantClient(tenantId);
                const t = await tenantDb(tenantId);
                await t.facility.count(); // tenant user can read its own tables
                return "tenant user connected";
            },
        },
    ];
}

/** Create the tenant record, its database, its MySQL user, and apply the schema. */
export async function createTenant(input: CreateTenantInput): Promise<{ tenantId: string; runId: string }> {
    const { dbName, dbUser } = tenantNames(input.slug);
    const password = newDbPassword();
    const db = controlDb();

    const tenant = await db.tenant.create({
        data: {
            slug: input.slug,
            name: input.name,
            createdBy: input.createdBy,
            timezone: input.timezone,
            currency: input.currency,
            contactName: input.contactName,
            contactPhone: input.contactPhone,
            contactEmail: input.contactEmail,
            notes: input.notes,
            dbName,
            dbUser,
            dbPasswordEnc: encryptData(password),
            status: "PROVISIONING",
        },
    });

    return { tenantId: tenant.id, runId: await provision(tenant.id, dbName, dbUser, () => password) };
}

/** Re-run provisioning for a FAILED (or PROVISIONING) tenant. */
export async function retryTenant(tenantId: string): Promise<string> {
    const t = await controlDb().tenant.findUniqueOrThrow({ where: { id: tenantId } });
    if (t.status === "ARCHIVED") throw new Error("Tenant is archived");
    return provision(t.id, t.dbName, t.dbUser, () => decryptData(t.dbPasswordEnc));
}

async function provision(tenantId: string, dbName: string, dbUser: string, getPassword: () => string): Promise<string> {
    const db = controlDb();
    await db.tenant.update({ where: { id: tenantId }, data: { status: "PROVISIONING", lastError: null } });
    try {
        const runId = await executeRun(tenantId, "CREATE_TENANT", tenantSteps(tenantId, dbName, dbUser, getPassword));
        await db.tenant.update({ where: { id: tenantId }, data: { status: "ACTIVE" } });
        logger.success("Business", `Tenant ${dbName} provisioned`);
        return runId;
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await db.tenant.update({ where: { id: tenantId }, data: { status: "FAILED", lastError: message } }).catch(() => {});
        logger.error("Business", `Provisioning ${dbName} failed: ${message}`);
        throw e;
    }
}

/** Apply pending tenant migrations to one tenant. */
export async function migrateTenant(tenantId: string): Promise<{ version: number; applied: string[] }> {
    const t = await controlDb().tenant.findUniqueOrThrow({ where: { id: tenantId } });
    assertIdentifier(t.dbName, "database name");
    const result = await withAdmin((a) => applyMigrations(a, "tenant"), t.dbName);
    if (result.version !== t.schemaVersion) {
        await controlDb().tenant.update({ where: { id: tenantId }, data: { schemaVersion: result.version } });
    }
    return result;
}

/** Control plane + every ACTIVE/PAUSED tenant behind the latest tenant schema. Never throws per tenant. */
export async function migrateAll(): Promise<{ control: string[]; tenants: { slug: string; applied?: string[]; error?: string }[] }> {
    const control = await ensureControlPlane();
    const target = latestVersion("tenant");
    const tenants = await controlDb().tenant.findMany({
        where: { status: { in: ["ACTIVE", "PAUSED"] }, schemaVersion: { lt: target } },
        select: { id: true, slug: true },
    });
    const results: { slug: string; applied?: string[]; error?: string }[] = [];
    for (const t of tenants) {
        try {
            const r = await migrateTenant(t.id);
            results.push({ slug: t.slug, applied: r.applied });
        } catch (e) {
            const error = e instanceof Error ? e.message : String(e);
            logger.error("Business", `Tenant ${t.slug} migration failed: ${error}`);
            results.push({ slug: t.slug, error });
        }
    }
    return { control: control.applied, tenants: results };
}

/**
 * Permanently delete a tenant: its MySQL user, its database and its control-plane rows.
 * Returns the WhatsApp sessions that were linked (they stay in BUSINESS mode; unlink decides).
 */
export async function dropTenant(tenantId: string): Promise<{ slug: string; unlinkedSessions: string[] }> {
    const db = controlDb();
    const t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, include: { sessions: true } });
    assertIdentifier(t.dbName, "database name");
    assertIdentifier(t.dbUser, "database user");
    if (running.has(tenantId)) throw new Error("A provisioning run is in progress for this tenant");

    await evictTenantClient(tenantId);
    const host = tenantUserHost();
    await withAdmin(async (a) => {
        await a.$executeRawUnsafe(`DROP USER IF EXISTS '${t.dbUser}'@'${host}'`);
        await a.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${t.dbName}\``);
    });
    // businesses first: they RESTRICT-reference tenant_sessions; the rest cascades from tenants
    await db.$transaction([
        db.business.deleteMany({ where: { tenantId } }),
        db.tenant.delete({ where: { id: tenantId } }),
    ]);
    logger.warn("Business", `Tenant ${t.slug} dropped (database ${t.dbName}, user ${t.dbUser})`);
    return { slug: t.slug, unlinkedSessions: t.sessions.map((s) => s.waSessionId) };
}
