import { PrismaClient as RawClient } from "@prisma/client";
import { PrismaClient as ControlClient } from "@/generated/business-control";
import { PrismaClient as TenantClient } from "@/generated/business-tenant";
import { decryptData } from "@/lib/crypto";
import { logger } from "@/lib/logger";
import { adminUrl, controlUrl, tenantUrl } from "./config";

export type { ControlClient, TenantClient };

const g = globalThis as unknown as {
    __bizControl?: ControlClient;
    __bizTenants?: Map<string, { client: TenantClient; lastUsed: number }>;
    __bizSweeper?: NodeJS.Timeout;
};

/** Control-plane client (wa_akg_business). */
export function controlDb(): ControlClient {
    if (!g.__bizControl) {
        g.__bizControl = new ControlClient({ datasourceUrl: controlUrl(), log: ["warn", "error"] });
    }
    return g.__bizControl;
}

/**
 * Short-lived privileged client for provisioning/migrations. Always disconnect after use:
 *   await withAdmin(async (db) => { ... }, "biz_foo")
 */
export async function withAdmin<T>(fn: (db: RawClient) => Promise<T>, database = "mysql"): Promise<T> {
    const db = new RawClient({ datasourceUrl: adminUrl(database), log: ["warn", "error"] });
    try {
        return await fn(db);
    } finally {
        await db.$disconnect();
    }
}

// ── Per-tenant clients (tenant's own MySQL user, DML only) ──

const MAX_TENANT_CLIENTS = Number(process.env.BUSINESS_TENANT_CLIENT_CACHE || 50);
const IDLE_MS = 10 * 60 * 1000;

function cache() {
    if (!g.__bizTenants) g.__bizTenants = new Map();
    if (!g.__bizSweeper) {
        g.__bizSweeper = setInterval(() => {
            const now = Date.now();
            for (const [id, entry] of g.__bizTenants!) {
                if (now - entry.lastUsed > IDLE_MS) void evictTenantClient(id);
            }
        }, 60 * 1000);
        g.__bizSweeper.unref?.();
    }
    return g.__bizTenants;
}

export async function evictTenantClient(tenantId: string): Promise<void> {
    const entry = cache().get(tenantId);
    if (!entry) return;
    cache().delete(tenantId);
    await entry.client.$disconnect().catch((e) => logger.warn("Business", `Disconnect failed for tenant ${tenantId}`, e));
}

/** Prisma client for one tenant's database, connected as that tenant's own MySQL user. */
export async function tenantDb(tenantId: string): Promise<TenantClient> {
    const c = cache();
    const hit = c.get(tenantId);
    if (hit) {
        hit.lastUsed = Date.now();
        // refresh LRU position
        c.delete(tenantId);
        c.set(tenantId, hit);
        return hit.client;
    }

    const tenant = await controlDb().tenant.findUnique({
        where: { id: tenantId },
        select: { dbName: true, dbUser: true, dbPasswordEnc: true, status: true },
    });
    if (!tenant) throw new Error(`Tenant ${tenantId} not found`);
    if (tenant.status === "ARCHIVED") throw new Error(`Tenant ${tenantId} is archived`);

    const client = new TenantClient({
        datasourceUrl: tenantUrl(tenant.dbName, tenant.dbUser, decryptData(tenant.dbPasswordEnc)),
        log: ["warn", "error"],
    });

    if (c.size >= MAX_TENANT_CLIENTS) {
        const oldest = c.keys().next().value;
        if (oldest) await evictTenantClient(oldest);
    }
    c.set(tenantId, { client, lastUsed: Date.now() });
    return client;
}

export async function disconnectAllBusinessClients(): Promise<void> {
    for (const id of [...cache().keys()]) await evictTenantClient(id);
    if (g.__bizSweeper) {
        clearInterval(g.__bizSweeper);
        g.__bizSweeper = undefined;
    }
    await g.__bizControl?.$disconnect();
    g.__bizControl = undefined;
}
