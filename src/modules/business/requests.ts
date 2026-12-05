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

export const BUSINESS_SLUG_RE = /^[a-z][a-z0-9_]{1,39}$/;
export const ENTRY_CODE_RE = /^[A-Z0-9]{3,20}$/;

const tenantInputSchema = z.object({
    name: z.string().trim().min(2).max(120),
    slug: z.string().regex(TENANT_SLUG_RE, "Database slug must be 3–30 chars, start with a letter, and use only a–z, 0–9, _"),
    timezone: z.string().refine(isTimezone, "Unknown timezone"),
    currency: z.string().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code"),
    contactName: optStr(120),
    contactPhone: optStr(32),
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

export type CreateTenantRequest = z.infer<typeof createTenantRequestSchema>;
export type AddBusinessRequest = z.infer<typeof addBusinessRequestSchema>;
export type BusinessInput = z.infer<typeof businessInputSchema>;

/** First validation problem as "field: message". */
export function firstIssue(error: z.ZodError): string {
    const issue = error.issues[0];
    return issue ? `${issue.path.join(".") || "request"}: ${issue.message}` : "Invalid request";
}
