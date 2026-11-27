import fs from "fs";
import path from "path";
import crypto from "crypto";
import type { PrismaClient } from "@prisma/client";

/**
 * Minimal SQL migration runner for the business databases.
 * Files: prisma/business/<kind>-migrations/NNNN_name.sql, applied in order and recorded
 * in a `_migrations` table inside the target database. Already-applied files are skipped;
 * an applied file whose content changed is an error (write a new file instead).
 */

export type MigrationKind = "control" | "tenant";

export interface MigrationFile {
    name: string;
    version: number;
    sql: string;
    checksum: string;
}

export function migrationsDir(kind: MigrationKind): string {
    return path.join(process.cwd(), "prisma", "business", `${kind}-migrations`);
}

export function loadMigrations(kind: MigrationKind): MigrationFile[] {
    const dir = migrationsDir(kind);
    if (!fs.existsSync(dir)) throw new Error(`Migrations directory not found: ${dir}`);
    return fs
        .readdirSync(dir)
        .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
        .sort()
        .map((name) => {
            const sql = fs.readFileSync(path.join(dir, name), "utf8");
            return {
                name,
                version: parseInt(name.slice(0, 4), 10),
                sql,
                checksum: crypto.createHash("sha256").update(sql).digest("hex"),
            };
        });
}

export function latestVersion(kind: MigrationKind): number {
    const files = loadMigrations(kind);
    return files.length ? files[files.length - 1].version : 0;
}

/** Split a Prisma-generated SQL script into statements (no procedures/triggers expected). */
export function splitSql(sql: string): string[] {
    return sql
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .split(/;\s*(?:\n|$)/)
        .map((s) => s.trim())
        .filter(Boolean);
}

/**
 * Apply pending migrations using `client`, which must be connected to the target database
 * with DDL rights. Returns the resulting schema version.
 */
export async function applyMigrations(client: PrismaClient, kind: MigrationKind): Promise<{ version: number; applied: string[] }> {
    await client.$executeRawUnsafe(
        "CREATE TABLE IF NOT EXISTS `_migrations` (" +
        "`name` VARCHAR(191) NOT NULL PRIMARY KEY, `checksum` CHAR(64) NOT NULL, " +
        "`appliedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) DEFAULT CHARSET=utf8mb4"
    );
    const done = await client.$queryRawUnsafe<{ name: string; checksum: string }[]>("SELECT `name`, `checksum` FROM `_migrations`");
    const doneMap = new Map(done.map((r) => [r.name, r.checksum]));

    const applied: string[] = [];
    let version = 0;
    for (const m of loadMigrations(kind)) {
        const prev = doneMap.get(m.name);
        if (prev) {
            if (prev !== m.checksum) throw new Error(`Migration ${kind}/${m.name} was modified after being applied`);
            version = m.version;
            continue;
        }
        // MySQL DDL auto-commits, so a failure leaves earlier statements applied.
        // Generated statements are CREATE/ALTER on a known state; fix forward with a new file.
        for (const stmt of splitSql(m.sql)) {
            await client.$executeRawUnsafe(stmt);
        }
        await client.$executeRawUnsafe("INSERT INTO `_migrations` (`name`, `checksum`) VALUES (?, ?)", m.name, m.checksum);
        applied.push(m.name);
        version = m.version;
    }
    return { version, applied };
}
