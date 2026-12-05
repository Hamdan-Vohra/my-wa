import { controlDb, type TenantClient } from "../db/clients";
import { DEFAULT_TEMPLATES } from "../types/sports-booking/templates";
import { formatMoney } from "./format";

/** Which tenant and businesses a WhatsApp session serves, and each business's settings (tenant DB). */

export interface BusinessRef {
    id: string;
    name: string;
    slug: string;
    entryCode: string;
}

export interface SessionRuntime {
    tenant: { id: string; slug: string; name: string; status: string; timezone: string; currency: string };
    businesses: BusinessRef[]; // ACTIVE sports-booking businesses on this session, oldest first
}

const TTL_MS = 30_000;
const g = globalThis as unknown as { __bizSessionRuntime?: Map<string, { at: number; value: SessionRuntime | null }> };

/** Cached for 30 s; null when the session isn't linked to a tenant. */
export async function getSessionRuntime(waSessionId: string): Promise<SessionRuntime | null> {
    g.__bizSessionRuntime ??= new Map();
    const hit = g.__bizSessionRuntime.get(waSessionId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

    const link = await controlDb().tenantSession.findUnique({
        where: { waSessionId },
        select: {
            tenant: { select: { id: true, slug: true, name: true, status: true, timezone: true, currency: true } },
            businesses: {
                where: { status: "ACTIVE", businessType: "SPORTS_BOOKING" },
                orderBy: { createdAt: "asc" },
                select: { id: true, name: true, slug: true, entryCode: true },
            },
        },
    });
    const value = link ? { tenant: link.tenant, businesses: link.businesses } : null;
    g.__bizSessionRuntime.set(waSessionId, { at: Date.now(), value });
    return value;
}

export function invalidateSessionRuntime(waSessionId?: string) {
    if (!g.__bizSessionRuntime) return;
    if (waSessionId) g.__bizSessionRuntime.delete(waSessionId);
    else g.__bizSessionRuntime.clear();
}

export type LoadedBusiness = Awaited<ReturnType<typeof loadBusiness>>;

/** Everything the flow needs about one business. */
export async function loadBusiness(db: TenantClient, ref: BusinessRef) {
    const [profile, settings, facilities, templates, paymentMethods, staff] = await Promise.all([
        db.businessProfile.findUnique({ where: { businessId: ref.id } }),
        db.slotSettings.findUnique({ where: { businessId: ref.id } }),
        db.facility.findMany({ where: { businessId: ref.id, isActive: true }, orderBy: { sortOrder: "asc" } }),
        db.messageTemplate.findMany({ where: { businessId: ref.id, isActive: true } }),
        db.paymentMethod.findMany({ where: { businessId: ref.id, isActive: true } }),
        db.staff.findMany({ where: { businessId: ref.id } }),
    ]);
    const tpl = new Map(templates.map((t) => [t.key, t.body]));
    return {
        ...ref,
        profile,
        settings: settings ?? {
            businessId: ref.id, slotDurationMin: 60, bufferMin: 0, minAdvanceMin: 0, maxAdvanceDays: 14,
            maxSlotsPerBooking: 3, holdTimeoutMin: 15, reminderBeforeMin: 60,
        },
        facilities,
        paymentMethods,
        staff,
        template: (key: string) => tpl.get(key) ?? DEFAULT_TEMPLATES[key] ?? "",
        acceptsCash: paymentMethods.some((p) => p.method === "CASH"),
    };
}

const METHOD_LABELS: Record<string, string> = {
    CASH: "Cash at the venue",
    BANK_TRANSFER: "Bank transfer",
    JAZZCASH: "JazzCash",
    EASYPAISA: "Easypaisa",
    CARD: "Card",
    OTHER: "Other",
};

/** The business's own instructions, or a list of its payment methods with account details. */
export function paymentInstructions(biz: LoadedBusiness, amount: number | string, currency: string): string {
    const custom = biz.profile?.paymentInstructions?.trim();
    const lines = biz.paymentMethods
        .filter((p) => p.method !== "CASH")
        .map((p) => `• ${METHOD_LABELS[p.method]}${p.accountTitle || p.accountNumber ? `: ${[p.accountTitle, p.accountNumber].filter(Boolean).join(" · ")}` : ""}`);
    const head = `Please pay ${formatMoney(amount, currency)}.`;
    if (custom) return `${head}\n${custom}`;
    return lines.length ? `${head}\n${lines.join("\n")}` : head;
}
