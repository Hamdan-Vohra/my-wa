/**
 * Business Automation database CLI.
 *
 *   npx tsx scripts/business-db.ts migrate                      control plane + all tenants
 *   npx tsx scripts/business-db.ts list
 *   npx tsx scripts/business-db.ts create-tenant <slug> "<name>" [--by <userId>]
 *   npx tsx scripts/business-db.ts retry-tenant <slug>
 *   npx tsx scripts/business-db.ts drop-tenant <slug> --yes     DROPS the tenant database and user
 *   npx tsx scripts/business-db.ts sync-slots                   run the booking jobs once (slots + expired holds)
 *
 * Reads .env from the working directory when present (Docker passes env vars directly).
 *
 * Adding a schema change (example for the tenant schema):
 *   1. edit prisma/business/tenant.prisma
 *   2. npx prisma migrate diff --from-url "<URL of a tenant DB at the current version>" \
 *        --to-schema-datamodel prisma/business/tenant.prisma --script \
 *        > prisma/business/tenant-migrations/0002_<name>.sql
 *      Review the SQL; never edit a file that has already been applied.
 *   3. npm run db:generate && npm run business:migrate
 */
try {
    process.loadEnvFile(".env");
} catch {
    /* no .env file: rely on the environment */
}
import { createTenant, dropTenant, migrateAll, retryTenant, ensureControlPlane } from "../src/modules/business/db/provisioner";
import { controlDb, disconnectAllBusinessClients } from "../src/modules/business/db/clients";
import { runHoldExpiryJob, runSlotJob } from "../src/modules/business/booking/jobs";

async function bySlug(slug: string) {
    const t = await controlDb().tenant.findUnique({ where: { slug } });
    if (!t) throw new Error(`No tenant with slug "${slug}"`);
    return t;
}

async function main() {
    const [cmd, ...args] = process.argv.slice(2);
    switch (cmd) {
        case "migrate": {
            console.log(JSON.stringify(await migrateAll(), null, 2));
            break;
        }
        case "list": {
            await ensureControlPlane();
            const rows = await controlDb().tenant.findMany({
                orderBy: { createdAt: "asc" },
                select: { slug: true, name: true, status: true, dbName: true, dbUser: true, schemaVersion: true, lastError: true },
            });
            console.table(rows);
            break;
        }
        case "create-tenant": {
            const [slug, name] = args;
            if (!slug || !name) throw new Error('Usage: create-tenant <slug> "<name>" [--by <userId>]');
            const byIdx = args.indexOf("--by");
            await ensureControlPlane();
            const res = await createTenant({ slug, name, createdBy: byIdx > -1 ? args[byIdx + 1] : "cli" });
            console.log("Created", res);
            break;
        }
        case "retry-tenant": {
            const t = await bySlug(args[0]);
            console.log("Run", await retryTenant(t.id));
            break;
        }
        case "drop-tenant": {
            if (!args.includes("--yes")) throw new Error("drop-tenant permanently deletes the tenant database. Re-run with --yes");
            const t = await bySlug(args[0]);
            console.log("Dropped", await dropTenant(t.id));
            break;
        }
        case "sync-slots": {
            console.table(await runSlotJob());
            console.log("Expired holds released:", await runHoldExpiryJob());
            break;
        }
        default:
            console.log("Commands: migrate | list | create-tenant <slug> <name> | retry-tenant <slug> | drop-tenant <slug> --yes | sync-slots");
            process.exitCode = 1;
    }
}

main()
    .catch((e) => {
        console.error(e instanceof Error ? e.message : e);
        process.exitCode = 1;
    })
    .finally(() => disconnectAllBusinessClients());
