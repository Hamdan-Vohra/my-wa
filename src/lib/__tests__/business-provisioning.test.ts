import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addBusinessRequestSchema, businessPatchSchema, createTenantRequestSchema, firstIssue, normalizePhone, tenantPatchSchema } from "../../modules/business/requests";
import { toMinutes } from "../../modules/business/types/sports-booking/config";
import { loadMigrations } from "../../modules/business/db/migrator";
import { STEP_LABELS } from "../../modules/business/steps";

const config = {
    facilities: [{ name: "Court 1", sport: "FUTSAL", indoor: true, capacity: 10 }],
    open24x7: true,
    openTime: "08:00",
    closeTime: "02:00",
    slotDuration: 60,
    bufferMin: 0,
    maxAdvanceDays: 14,
    holdTimeoutMin: 15,
    offPeakPrice: 3000,
    peakPrice: 5000,
    peakStart: "17:00",
    peakEnd: "01:00",
    weekendPeak: true,
    paymentMethods: ["CASH", "BANK_TRANSFER"],
    paymentInstructions: "",
    reminderMin: 60,
    welcomeMessage: "Welcome to {business}!",
};

const business = {
    type: "SPORTS_BOOKING",
    name: "Goal Arena DHA",
    slug: "goal_arena_dha",
    entryCode: "GOALDHA",
    waSessionId: "sess-1",
    phone: "",
    address: "",
    city: "Lahore",
    config,
};

const valid = {
    tenant: { name: "Goal Group", slug: "goal_group", timezone: "Asia/Karachi", currency: "PKR", contactPhone: "+923001234567", contactEmail: "" },
    business,
    confirmPurge: true,
};

const withPath = (obj: object, path: string[], value: unknown): object => {
    const clone = structuredClone(obj) as Record<string, unknown>;
    let cur = clone;
    for (const k of path.slice(0, -1)) cur = cur[k] as Record<string, unknown>;
    cur[path[path.length - 1]] = value;
    return clone;
};

describe("createTenantRequestSchema", () => {
    it("accepts the wizard payload and drops empty optional strings", () => {
        const r = createTenantRequestSchema.parse(valid);
        assert.equal(r.tenant.contactEmail, undefined);
        assert.equal(r.business.phone, undefined);
        assert.equal(r.business.city, "Lahore");
    });

    it("requires the purge confirmation", () => {
        assert.equal(createTenantRequestSchema.safeParse({ ...valid, confirmPurge: false }).success, false);
        assert.equal(createTenantRequestSchema.safeParse({ ...valid, confirmPurge: undefined }).success, false);
    });

    const rejects: [string, string[], unknown][] = [
        ["unsafe tenant slug", ["tenant", "slug"], "goal`; DROP"],
        ["tenant slug starting with a digit", ["tenant", "slug"], "1goal"],
        ["unknown timezone", ["tenant", "timezone"], "Mars/Olympus"],
        ["lowercase currency", ["tenant", "currency"], "pkr"],
        ["bad email", ["tenant", "contactEmail"], "nope"],
        ["unknown business type", ["business", "type"], "SALON"],
        ["lowercase entry code", ["business", "entryCode"], "goal"],
        ["no facilities", ["business", "config", "facilities"], []],
        ["slot shorter than 15 min", ["business", "config", "slotDuration"], 10],
        ["bad time", ["business", "config", "peakStart"], "25:00"],
        ["no payment method", ["business", "config", "paymentMethods"], []],
        ["unknown sport", ["business", "config", "facilities"], [{ name: "X", sport: "CURLING", indoor: true }]],
    ];
    for (const [what, path, value] of rejects) {
        it(`rejects ${what}`, () => {
            const r = createTenantRequestSchema.safeParse(withPath(valid, path, value));
            assert.equal(r.success, false);
            if (!r.success) assert.ok(firstIssue(r.error).startsWith(path.join(".")), firstIssue(r.error));
        });
    }

    it("rejects equal open and close times unless open 24/7", () => {
        const closed = withPath(withPath(valid, ["business", "config", "open24x7"], false), ["business", "config", "closeTime"], "08:00");
        assert.equal(createTenantRequestSchema.safeParse(closed).success, false);
        assert.equal(createTenantRequestSchema.safeParse(withPath(valid, ["business", "config", "closeTime"], "08:00")).success, true);
    });
});

describe("addBusinessRequestSchema", () => {
    it("needs no tenant block", () => {
        assert.equal(addBusinessRequestSchema.safeParse({ business, confirmPurge: true }).success, true);
    });
});

describe("toMinutes", () => {
    it("converts HH:MM", () => {
        assert.equal(toMinutes("00:00"), 0);
        assert.equal(toMinutes("17:30"), 1050);
        assert.equal(toMinutes("23:59"), 1439);
    });
});

describe("control migrations", () => {
    it("adds run input and step order in 0002", () => {
        const m = loadMigrations("control");
        assert.deepEqual(m.map((x) => x.version).slice(0, 2), [1, 2]);
        assert.match(m[1].sql, /provisioning_runs[\s\S]+ADD COLUMN `input` JSON/);
        assert.match(m[1].sql, /provisioning_steps[\s\S]+ADD COLUMN `position`/);
    });

    it("adds the portal tables in 0003", () => {
        const m = loadMigrations("control");
        assert.deepEqual(m.map((x) => x.version), [1, 2, 3]);
        for (const t of ["portal_accounts", "portal_login_codes", "portal_sessions"]) assert.match(m[2].sql, new RegExp(`CREATE TABLE \`${t}\``));
    });
});

describe("step labels", () => {
    it("labels every step the provisioner runs", () => {
        for (const key of ["create_database", "create_db_user", "apply_migrations", "verify_tenant_access", "link_session", "create_business", "seed_business"]) {
            assert.ok(STEP_LABELS[key], key);
        }
    });
});

describe("phone numbers and edit requests", () => {
    it("normalises international numbers and rejects local ones", () => {
        assert.equal(normalizePhone("+92 300-1234567"), "923001234567");
        assert.equal(normalizePhone("0092 (300) 1234567"), "923001234567");
        assert.equal(normalizePhone("923001234567"), "923001234567");
        assert.equal(normalizePhone("03001234567"), null);
        assert.equal(normalizePhone("12345"), null);
        assert.equal(normalizePhone("+92300abc4567"), null);
    });

    it("stores the wizard's contact phone as digits", () => {
        const r = createTenantRequestSchema.parse(valid);
        assert.equal(r.tenant.contactPhone, "923001234567");
        const bad = createTenantRequestSchema.safeParse({ ...valid, tenant: { ...valid.tenant, contactPhone: "0300 1234567" } });
        assert.ok(!bad.success && /international/.test(firstIssue(bad.error)));
    });

    it("parses tenant and business patches", () => {
        assert.deepEqual(tenantPatchSchema.parse({ contactPhone: "", contactEmail: "", notes: "  " }), { contactPhone: null, contactEmail: null, notes: null });
        assert.deepEqual(tenantPatchSchema.parse({ name: " Arena " }), { name: "Arena" });
        assert.equal(businessPatchSchema.parse({ entryCode: "arena1" }).entryCode, "ARENA1");
        assert.ok(!businessPatchSchema.safeParse({ settings: { maxAdvanceDays: 0 } }).success);
        assert.ok(!businessPatchSchema.safeParse({ settings: { slotDurationMin: 30 } }).data?.settings?.hasOwnProperty("slotDurationMin"), "slot length is not editable");
        assert.equal(businessPatchSchema.parse({ staff: [{ name: "A", phone: "+92 300 1234567", role: "OWNER", notifyOnBooking: true, canVerifyPayments: true }] }).staff?.[0].phone, "923001234567");
    });
});
