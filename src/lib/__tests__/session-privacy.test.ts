import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Guards the privacy contract in docs/BUSINESS_AUTOMATION_PLAN.md §5.3:
// every route that exposes raw WhatsApp data must use canReadSessionData
// (denied for BUSINESS sessions, no SUPERADMIN bypass), never canAccessSession.

const apiDir = path.join(__dirname, "..", "..", "app", "api");

const DATA_GROUPS = ["chat", "chats", "contacts", "groups", "labels", "messages", "media", "webhooks", "scheduler"];
const MESSAGING_GROUPS = ["autoreplies"];

function routeFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return routeFiles(full);
        return e.name === "route.ts" ? [full] : [];
    });
}

const rel = (f: string) => path.relative(apiDir, f);

describe("session data privacy", () => {
    for (const group of DATA_GROUPS) {
        const files = routeFiles(path.join(apiDir, group));
        it(`${group}/* routes check canReadSessionData (${files.length} routes)`, () => {
            assert.ok(files.length > 0, `no routes found under api/${group}`);
            for (const f of files) {
                const src = fs.readFileSync(f, "utf8");
                assert.match(src, /\bcanReadSessionData\(/, `${rel(f)} must call canReadSessionData`);
                assert.doesNotMatch(src, /\bcanAccessSession\b/, `${rel(f)} must not use canAccessSession (SUPERADMIN bypass)`);
            }
        });
    }

    for (const group of MESSAGING_GROUPS) {
        const files = routeFiles(path.join(apiDir, group));
        it(`${group}/* routes check canUseSessionMessaging`, () => {
            assert.ok(files.length > 0);
            for (const f of files) {
                const src = fs.readFileSync(f, "utf8");
                assert.match(src, /\bcanUseSessionMessaging\(/, `${rel(f)} must call canUseSessionMessaging`);
                assert.doesNotMatch(src, /\bcanAccessSession\b/, `${rel(f)} must not use canAccessSession`);
            }
        });
    }

    it("every API route group is classified", () => {
        const known = new Set([
            ...DATA_GROUPS,
            ...MESSAGING_GROUPS,
            // management / non-session routes
            "auth", "docs", "notifications", "profile", "sessions", "settings", "system", "user", "users", "business",
            // business portal → WA-AKG (shared secret, sends only; checked below)
            "internal",
        ]);
        const groups = fs.readdirSync(apiDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
        const unknown = groups.filter((g) => !known.has(g));
        assert.deepEqual(unknown, [], `classify new API groups in session-privacy.test.ts: ${unknown.join(", ")}`);
    });

    it("internal routes require the portal secret and never read WA-AKG's raw data", () => {
        const dir = path.join(apiDir, "internal");
        const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name === "route.ts");
        assert.ok(files.length > 0);
        for (const f of files) {
            const src = fs.readFileSync(path.join(f.parentPath, f.name), "utf8");
            assert.match(src, /checkInternalSecret\(/, `${f.parentPath}: must check x-portal-secret`);
            assert.doesNotMatch(src, /@\/lib\/prisma/, `${f.parentPath}: must not touch the wa_akg database`);
        }
    });
});
