import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { adminUrl, controlUrl, controlDbName, tenantNames, tenantUrl } from "../../modules/business/db/config";
import { loadMigrations, splitSql } from "../../modules/business/db/migrator";

describe("tenantNames", () => {
    it("derives database and user names", () => {
        assert.deepEqual(tenantNames("goal_group"), { dbName: "biz_goal_group", dbUser: "t_goal_group" });
    });

    it("keeps the MySQL user within 32 chars", () => {
        const slug = "a" + "b".repeat(29); // 30 chars
        assert.ok(tenantNames(slug).dbUser.length <= 32);
        assert.throws(() => tenantNames(slug + "c"));
    });

    it("rejects anything that could break out of an identifier", () => {
        for (const bad of ["ab", "1abc", "Goal", "goal-group", "goal`x", "goal'; DROP DATABASE x; --", "", "a b c"]) {
            assert.throws(() => tenantNames(bad), `${bad} should be rejected`);
        }
    });
});

describe("connection URLs", () => {
    beforeEach(() => {
        process.env.DATABASE_URL = "mysql://root:p%40ss@db:3306/wa_akg";
        delete process.env.BUSINESS_DB_ADMIN_URL;
        delete process.env.BUSINESS_DATABASE_URL;
        delete process.env.BUSINESS_TENANT_DB_HOST;
    });

    it("derives admin and control URLs from DATABASE_URL", () => {
        assert.equal(adminUrl(), "mysql://root:p%40ss@db:3306/mysql");
        assert.equal(adminUrl("biz_x"), "mysql://root:p%40ss@db:3306/biz_x");
        assert.equal(controlUrl(), "mysql://root:p%40ss@db:3306/wa_akg_business");
        assert.equal(controlDbName(), "wa_akg_business");
    });

    it("prefers explicit env vars", () => {
        process.env.BUSINESS_DB_ADMIN_URL = "mysql://prov:x@admin-host:3307/mysql";
        process.env.BUSINESS_DATABASE_URL = "mysql://app:y@db:3306/biz_control";
        assert.equal(adminUrl("biz_x"), "mysql://prov:x@admin-host:3307/biz_x");
        assert.equal(controlDbName(), "biz_control");
    });

    it("builds tenant URLs with the tenant's own credentials", () => {
        const u = new URL(tenantUrl("biz_goal", "t_goal", "Ab_-9xyz"));
        assert.equal(u.username, "t_goal");
        assert.equal(u.password, "Ab_-9xyz");
        assert.equal(u.host, "db:3306");
        assert.equal(u.pathname, "/biz_goal");
        assert.equal(u.searchParams.get("connection_limit"), "5");
        process.env.BUSINESS_TENANT_DB_HOST = "10.0.0.5:3306";
        assert.equal(new URL(tenantUrl("biz_goal", "t_goal", "pw")).host, "10.0.0.5:3306");
    });
});

describe("migrations", () => {
    it("splits statements and drops comments", () => {
        assert.deepEqual(splitSql("-- CreateTable\nCREATE TABLE a (x int);\n\n-- c\nALTER TABLE a ADD y int;\n"), [
            "CREATE TABLE a (x int)",
            "ALTER TABLE a ADD y int",
        ]);
    });

    for (const kind of ["control", "tenant"] as const) {
        it(`${kind} migrations are ordered, versioned and parse`, () => {
            const files = loadMigrations(kind);
            assert.ok(files.length >= 1);
            assert.equal(files[0].name, "0001_init.sql");
            files.forEach((f, i) => assert.equal(f.version, i + 1, `${f.name} should be version ${i + 1}`));
            for (const f of files) {
                const stmts = splitSql(f.sql);
                assert.ok(stmts.length > 0);
                for (const s of stmts) assert.ok(!s.trim().endsWith(";"));
            }
        });
    }

    it("tenant init creates every table in the schema", () => {
        const sql = loadMigrations("tenant")[0].sql;
        for (const table of ["business_profile", "facilities", "slots", "customers", "bookings", "payments", "conversations", "chat_messages", "session_routes", "staff", "audit_logs"]) {
            assert.match(sql, new RegExp("CREATE TABLE `" + table + "`"));
        }
    });
});
