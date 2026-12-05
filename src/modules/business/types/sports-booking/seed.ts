import type { TenantClient } from "../../db/clients";
import { toMinutes, type SportsBookingConfig } from "./config";
import { DEFAULT_TEMPLATES } from "./templates";

export interface SeedContext {
    businessId: string;
    businessName: string;
    phone?: string;
    address?: string;
    city?: string;
    ownerName?: string;
    ownerPhone?: string;
}

const WEEKEND_DAYS = [0, 6]; // Sunday, Saturday

/**
 * Write a new business's setup into the tenant database.
 * Idempotent for provisioning retries: setup rows for this business are replaced in one transaction.
 * Only for businesses without bookings yet (facility deletes are RESTRICTed by bookings).
 * Time ranges whose end is before their start run past midnight (e.g. peak 17:00–01:00).
 */
export async function seedSportsBooking(db: TenantClient, ctx: SeedContext, cfg: SportsBookingConfig): Promise<string> {
    const { businessId } = ctx;
    const ownerPhone = ctx.ownerPhone || ctx.phone;

    const facilities = cfg.facilities.map((f, i) => ({
        businessId,
        name: f.name,
        sport: f.sport,
        isIndoor: f.indoor,
        capacity: f.capacity ?? null,
        sortOrder: i,
    }));

    const hours = cfg.open24x7
        ? [] // no rows = open 24/7
        : [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
              businessId,
              dayOfWeek,
              openMinute: toMinutes(cfg.openTime),
              closeMinute: toMinutes(cfg.closeTime),
          }));

    const pricing = [
        { businessId, name: "Off-peak", startMinute: 0, endMinute: 1440, pricePerSlot: cfg.offPeakPrice, priority: 0 },
        { businessId, name: "Peak", startMinute: toMinutes(cfg.peakStart), endMinute: toMinutes(cfg.peakEnd), pricePerSlot: cfg.peakPrice, priority: 10 },
        ...(cfg.weekendPeak
            ? WEEKEND_DAYS.map((dayOfWeek) => ({
                  businessId, name: "Weekend", dayOfWeek, startMinute: 0, endMinute: 1440, pricePerSlot: cfg.peakPrice, priority: 20,
              }))
            : []),
    ];

    const templates = Object.entries({ ...DEFAULT_TEMPLATES, WELCOME: cfg.welcomeMessage }).map(([key, body]) => ({ businessId, key, body }));

    const profile = {
        address: ctx.address ?? null,
        city: ctx.city ?? null,
        phone: ctx.phone ?? null,
        paymentInstructions: cfg.paymentInstructions || null,
    };
    const slotSettings = {
        slotDurationMin: cfg.slotDuration,
        bufferMin: cfg.bufferMin,
        maxAdvanceDays: cfg.maxAdvanceDays,
        holdTimeoutMin: cfg.holdTimeoutMin,
        reminderBeforeMin: cfg.reminderMin,
    };

    await db.$transaction([
        db.facility.deleteMany({ where: { businessId } }),
        db.operatingHours.deleteMany({ where: { businessId } }),
        db.pricingRule.deleteMany({ where: { businessId } }),
        db.paymentMethod.deleteMany({ where: { businessId } }),
        db.messageTemplate.deleteMany({ where: { businessId } }),
        db.staff.deleteMany({ where: { businessId, role: "OWNER" } }),

        db.businessProfile.upsert({ where: { businessId }, create: { businessId, ...profile }, update: profile }),
        db.slotSettings.upsert({ where: { businessId }, create: { businessId, ...slotSettings }, update: slotSettings }),
        db.facility.createMany({ data: facilities }),
        db.operatingHours.createMany({ data: hours }),
        db.pricingRule.createMany({ data: pricing }),
        db.paymentMethod.createMany({ data: cfg.paymentMethods.map((method) => ({ businessId, method })) }),
        db.messageTemplate.createMany({ data: templates }),
        ...(ownerPhone
            ? [db.staff.create({
                  data: { businessId, name: ctx.ownerName || ctx.businessName, phone: ownerPhone, role: "OWNER", canVerifyPayments: true },
              })]
            : []),
        db.auditLog.create({ data: { businessId, actor: "PROVISIONER", action: "SEED", entity: "business", entityId: businessId } }),
    ]);

    return `${facilities.length} facilities, ${pricing.length} price rules, ${cfg.paymentMethods.length} payment methods, ${templates.length} messages`;
}
