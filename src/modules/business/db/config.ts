/**
 * Connection settings for the Business Automation databases.
 *
 *   BUSINESS_DB_ADMIN_URL   privileged account used ONLY for provisioning and migrations
 *                           (CREATE DATABASE / CREATE USER / GRANT / DDL).
 *                           Default: DATABASE_URL credentials, database "mysql".
 *   BUSINESS_DATABASE_URL   control-plane database (tenants, businesses, runs).
 *                           Default: DATABASE_URL credentials, database "wa_akg_business".
 *   BUSINESS_TENANT_DB_HOST host[:port] the app uses to reach tenant databases.
 *                           Default: host of BUSINESS_DB_ADMIN_URL.
 *   BUSINESS_TENANT_USER_HOST MySQL host part for tenant users (default "%").
 *   BUSINESS_TENANT_CONNECTION_LIMIT pool size per tenant client (default 5).
 */

function withDatabase(url: string, database: string): string {
    const u = new URL(url);
    u.pathname = `/${database}`;
    return u.toString();
}

function baseUrl(): string {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    return url;
}

export function adminUrl(database = "mysql"): string {
    return withDatabase(process.env.BUSINESS_DB_ADMIN_URL || baseUrl(), database);
}

export function controlUrl(): string {
    return process.env.BUSINESS_DATABASE_URL || withDatabase(baseUrl(), "wa_akg_business");
}

export function controlDbName(): string {
    const name = decodeURIComponent(new URL(controlUrl()).pathname.replace(/^\//, ""));
    assertIdentifier(name, "control database name");
    return name;
}

export function tenantUrl(dbName: string, dbUser: string, password: string): string {
    // The portal has no admin URL: it sets BUSINESS_TENANT_DB_HOST
    const hostPort = process.env.BUSINESS_TENANT_DB_HOST || new URL(adminUrl()).host;
    const limit = Number(process.env.BUSINESS_TENANT_CONNECTION_LIMIT || 5);
    const u = new URL(`mysql://${hostPort}`);
    u.username = encodeURIComponent(dbUser);
    u.password = encodeURIComponent(password);
    u.pathname = `/${dbName}`;
    u.searchParams.set("connection_limit", String(limit));
    return u.toString();
}

export function tenantUserHost(): string {
    const host = process.env.BUSINESS_TENANT_USER_HOST || "%";
    if (!/^[A-Za-z0-9.%_-]{1,255}$/.test(host)) throw new Error("Invalid BUSINESS_TENANT_USER_HOST");
    return host;
}

/** Only these characters ever reach a DDL statement as an identifier. */
export function assertIdentifier(value: string, what: string): void {
    if (!/^[a-z0-9_]{1,64}$/.test(value)) throw new Error(`Invalid ${what}: ${value}`);
}

/** Tenant slug → names. Slug ≤ 30 chars so the MySQL user name (max 32) fits. */
export const TENANT_SLUG_RE = /^[a-z][a-z0-9_]{2,29}$/;

export function tenantNames(slug: string): { dbName: string; dbUser: string } {
    if (!TENANT_SLUG_RE.test(slug)) {
        throw new Error("Tenant slug must be 3–30 chars, start with a letter, and use only a–z, 0–9, _");
    }
    return { dbName: `biz_${slug}`, dbUser: `t_${slug}` };
}
