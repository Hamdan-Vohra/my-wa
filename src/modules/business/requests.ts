import { z } from "zod";
import { TENANT_SLUG_RE } from "./db/config";
import { BUSINESS_TYPE_KEYS } from "./types/registry";
import { sportsBookingConfigSchema } from "./types/sports-booking/config";

/** Request bodies for the provisioning API (no server-only imports, so tests can load it). */

const optStr = (max: number) =>
    z.string().trim().max(max).optional().transform((v) => v || undefined);

function isTimezone(tz: string): boolean {
    try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

/**
 * WhatsApp phone number in international format, stored as digits only: "+92 300-1234567" → "923001234567".
 * A leading 0 (local format) is rejected: staff alerts are sent to <digits>@s.whatsapp.net.
 */
export function normalizePhone(raw: string): string | null {
    const s = raw.trim().replace(/[\s\-().]/g, "");
    const digits = s.startsWith("+") ? s.slice(1) : s.startsWith("00") ? s.slice(2) : s;
    return /^[1-9]\d{9,14}$/.test(digits) ? digits : null;
}
const PHONE_MSG = "Phone must be in international format with country code, e.g. +923001234567";
export const phoneSchema = z.string().transform((v, ctx) => {
    const p = normalizePhone(v);
    if (!p) ctx.addIssue({ code: "custom", message: PHONE_MSG });
    return p ?? "";
});
const optPhone = z.string().optional().transform((v, ctx) => {
    if (!v?.trim()) return undefined;
    const p = normalizePhone(v);
    if (!p) ctx.addIssue({ code: "custom", message: PHONE_MSG });
    return p ?? undefined;
});

export const BUSINESS_SLUG_RE = /^[a-z][a-z0-9_]{1,39}$/;
export const ENTRY_CODE_RE = /^[A-Z0-9]{3,20}$/;

const tenantInputSchema = z.object({
    name: z.string().trim().min(2).max(120),
    slug: z.string().regex(TENANT_SLUG_RE, "Database slug must be 3–30 chars, start with a letter, and use only a–z, 0–9, _"),
    timezone: z.string().refine(isTimezone, "Unknown timezone"),
    currency: z.string().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code"),
    contactName: optStr(120),
    contactPhone: optPhone,
    contactEmail: z.union([z.literal(""), z.email().max(191)]).optional().transform((v) => v || undefined),
    notes: optStr(2000),
});

const businessInputSchema = z.object({
    type: z.enum(BUSINESS_TYPE_KEYS),
    name: z.string().trim().min(2).max(120),
    slug: z.string().regex(BUSINESS_SLUG_RE, "Business slug must be 2–40 chars, start with a letter: a–z, 0–9, _"),
    entryCode: z.string().regex(ENTRY_CODE_RE, "Entry code must be 3–20 capital letters or digits"),
    waSessionId: z.string().min(1).max(191),
    phone: optStr(32),
    address: optStr(255),
    city: optStr(120),
    config: sportsBookingConfigSchema,
});

const purgeConfirmed = z.literal(true, { error: "Confirm that the WhatsApp number's stored chats, contacts and media will be deleted" });

export const createTenantRequestSchema = z.object({
    tenant: tenantInputSchema,
    business: businessInputSchema,
    confirmPurge: purgeConfirmed,
});
export const addBusinessRequestSchema = z.object({
    business: businessInputSchema,
    confirmPurge: purgeConfirmed,
});

// ───────────── editing (after setup) ─────────────

const nullableStr = (max: number) =>
    z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v || null));

export const tenantPatchSchema = z.object({
    status: z.enum(["ACTIVE", "PAUSED"]).optional(),
    name: z.string().trim().min(2).max(120).optional(),
    contactName: nullableStr(120),
    contactPhone: z.string().nullable().optional().transform((v, ctx) => {
        if (v === undefined) return undefined;
        if (v === null || !v.trim()) return null;
        const p = normalizePhone(v);
        if (!p) ctx.addIssue({ code: "custom", message: PHONE_MSG });
        return p;
    }),
    contactEmail: z.union([z.literal(""), z.email().max(191)]).nullable().optional().transform((v) => (v === undefined ? undefined : v || null)),
    notes: nullableStr(2000),
    /** Also update the OWNER entry in every business's staff list (name and phone). Default true. */
    syncOwner: z.boolean().optional(),
});
export type TenantPatch = z.infer<typeof tenantPatchSchema>;

const STAFF_ROLES = ["OWNER", "MANAGER", "RECEPTION"] as const;
const PAYMENT_METHOD_TYPES = ["CASH", "BANK_TRANSFER", "JAZZCASH", "EASYPAISA", "CARD", "OTHER"] as const;

/**
 * PATCH /api/business/businesses/{id}. Every section is optional; lists (staff, paymentMethods) replace the
 * whole list (rows with an id are updated, rows without one are added, missing rows are removed).
 * Deliberately not editable here: slot duration / buffer, opening hours, prices, time zone and currency;
 * they change already generated slots and booked prices (dashboard phase).
 */
export const businessPatchSchema = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    entryCode: z.string().trim().toUpperCase().regex(ENTRY_CODE_RE, "Entry code must be 3–20 capital letters or digits").optional(),
    status: z.enum(["ACTIVE", "PAUSED"]).optional(),
    whatsapp: z.object({ waSessionId: z.string().min(1).max(191), confirmPurge: z.boolean().optional() }).optional(),
    profile: z.object({
        phone: nullableStr(32),
        address: nullableStr(255),
        city: nullableStr(120),
        mapUrl: z.union([z.literal(""), z.url().max(512)]).nullable().optional().transform((v) => (v === undefined ? undefined : v || null)),
        description: nullableStr(2000),
        policiesText: nullableStr(4000),
        paymentInstructions: nullableStr(2000),
    }).optional(),
    settings: z.object({
        minAdvanceMin: z.number().int().min(0).max(10080).optional(),
        maxAdvanceDays: z.number().int().min(1).max(90).optional(),
        maxSlotsPerBooking: z.number().int().min(1).max(12).optional(),
        holdTimeoutMin: z.number().int().min(5).max(1440).optional(),
        reminderBeforeMin: z.number().int().min(0).max(2880).optional(),
    }).optional(),
    facilities: z.array(z.object({
        id: z.string().min(1),
        name: z.string().trim().min(1).max(120),
        isActive: z.boolean(),
    })).optional(),
    paymentMethods: z.array(z.object({
        id: z.string().min(1).optional(),
        method: z.enum(PAYMENT_METHOD_TYPES),
        accountTitle: nullableStr(120),
        accountNumber: nullableStr(60),
        isActive: z.boolean().default(true),
    })).max(20).optional(),
    staff: z.array(z.object({
        id: z.string().min(1).optional(),
        name: z.string().trim().min(1).max(120),
        phone: phoneSchema,
        role: z.enum(STAFF_ROLES),
        notifyOnBooking: z.boolean(),
        canVerifyPayments: z.boolean(),
    })).max(50).optional(),
});
export type BusinessPatch = z.infer<typeof businessPatchSchema>;

export type CreateTenantRequest = z.infer<typeof createTenantRequestSchema>;
export type AddBusinessRequest = z.infer<typeof addBusinessRequestSchema>;
export type BusinessInput = z.infer<typeof businessInputSchema>;

/** First validation problem as "field: message". */
export function firstIssue(error: z.ZodError): string {
    const issue = error.issues[0];
    return issue ? `${issue.path.join(".") || "request"}: ${issue.message}` : "Invalid request";
}
