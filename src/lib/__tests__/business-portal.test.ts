import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { can, mergeAccess } from "../../modules/business/portal/permissions";
import { checkInternalSecret } from "../../modules/business/portal/internal";
import { allow, resetLimits } from "../../../portal/src/lib/rate-limit";

describe("portal permissions", () => {
    it("gives each role its own menu", () => {
        const owner = { role: "OWNER" as const, canVerifyPayments: false };
        const manager = { role: "MANAGER" as const, canVerifyPayments: false };
        const reception = { role: "RECEPTION" as const, canVerifyPayments: false };
        assert.ok(can(owner, "settings.manage") && can(owner, "payments.verify"));
        assert.ok(can(manager, "analytics.view") && can(manager, "chats.reply"));
        assert.ok(!can(manager, "settings.manage") && !can(manager, "payments.verify"));
        assert.ok(can(reception, "bookings.manage"));
        assert.ok(!can(reception, "customers.view") && !can(reception, "analytics.view") && !can(reception, "chats.view"));
        assert.ok(can({ ...reception, canVerifyPayments: true }, "payments.verify"));
        assert.ok(!can(null, "bookings.view"));
    });

    it("merges several staff rows of one phone", () => {
        assert.deepEqual(mergeAccess([{ role: "RECEPTION", canVerifyPayments: true }, { role: "MANAGER", canVerifyPayments: false }]), { role: "MANAGER", canVerifyPayments: true });
        assert.equal(mergeAccess([]), null);
    });
});

describe("portal plumbing", () => {
    it("checks the internal secret in constant time and refuses short secrets", () => {
        const old = process.env.PORTAL_INTERNAL_SECRET;
        process.env.PORTAL_INTERNAL_SECRET = "short";
        assert.equal(checkInternalSecret("short"), false, "secrets under 32 chars disable the endpoint");
        process.env.PORTAL_INTERNAL_SECRET = "x".repeat(40);
        assert.equal(checkInternalSecret("x".repeat(40)), true);
        assert.equal(checkInternalSecret("x".repeat(39)), false);
        assert.equal(checkInternalSecret(null), false);
        process.env.PORTAL_INTERNAL_SECRET = old;
    });

    it("signs the pending client choice and rejects tampering or expiry", async () => {
        process.env.ENCRYPTION_KEY ??= "test-key-for-pending-cookie-0123456789";
        const { signPending, readPending } = await import("../../../portal/src/lib/session");
        const c = signPending(["a1", "a2"], false, 1_000_000);
        assert.deepEqual(readPending(c.value, 1_000_000 + 60_000), ["a1", "a2"]);
        assert.equal(readPending(c.value, 1_000_000 + 6 * 60_000), null, "expired after 5 min");
        const [body, sig] = c.value.split(".");
        const forged = Buffer.from(JSON.stringify({ a: ["other"], e: 9e15 })).toString("base64url");
        assert.equal(readPending(`${forged}.${sig}`), null);
        assert.equal(readPending(`${body}.AAAA`), null);
        assert.equal(c.options.httpOnly, true);
    });

    it("limits requests per window", () => {
        resetLimits();
        for (let i = 0; i < 3; i++) assert.ok(allow("k", 3, 1000, 0));
        assert.equal(allow("k", 3, 1000, 10), false);
        assert.ok(allow("k", 3, 1000, 1001), "new window");
    });
});
