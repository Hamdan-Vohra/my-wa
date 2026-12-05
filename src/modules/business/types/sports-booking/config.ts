import { z } from "zod";

/** Configuration collected by the wizard for a Sports Indoor / Ground Booking business. Client-safe. */

export const SPORTS = ["FUTSAL", "CRICKET", "PADEL", "BADMINTON", "TENNIS", "BASKETBALL", "OTHER"] as const;
export const PAYMENT_METHODS = ["CASH", "BANK_TRANSFER", "JAZZCASH", "EASYPAISA", "CARD", "OTHER"] as const;

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");

/** "17:30" → 1050 */
export function toMinutes(hhmm: string): number {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
}

export const sportsBookingConfigSchema = z
    .object({
        facilities: z
            .array(
                z.object({
                    name: z.string().trim().min(1, "Every facility needs a name").max(120),
                    sport: z.enum(SPORTS),
                    indoor: z.boolean(),
                    capacity: z.number().int().min(1).max(500).optional(),
                })
            )
            .min(1, "Add at least one court / ground")
            .max(50),
        open24x7: z.boolean(),
        openTime: HHMM,
        closeTime: HHMM,
        slotDuration: z.number().int().min(15).max(240),
        bufferMin: z.number().int().min(0).max(120),
        maxAdvanceDays: z.number().int().min(1).max(90),
        holdTimeoutMin: z.number().int().min(5).max(1440),
        offPeakPrice: z.number().min(0).max(10_000_000),
        peakPrice: z.number().min(0).max(10_000_000),
        peakStart: HHMM,
        peakEnd: HHMM,
        weekendPeak: z.boolean(),
        paymentMethods: z.array(z.enum(PAYMENT_METHODS)).min(1, "Select at least one payment method"),
        paymentInstructions: z.string().trim().max(2000).optional(),
        reminderMin: z.number().int().min(0).max(2880),
        welcomeMessage: z.string().trim().min(1).max(1000),
    })
    .refine((c) => c.open24x7 || c.openTime !== c.closeTime, { message: "Opening and closing time can't be the same", path: ["closeTime"] });

export type SportsBookingConfig = z.infer<typeof sportsBookingConfigSchema>;
