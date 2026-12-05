import { sportsBookingConfigSchema } from "./sports-booking/config";

/** Business types (docs/BUSINESS_AUTOMATION_PLAN.md §3). Client-safe. */
export const BUSINESS_TYPES = {
    SPORTS_BOOKING: {
        key: "SPORTS_BOOKING",
        title: "Sports Indoor / Ground Booking",
        configSchema: sportsBookingConfigSchema,
    },
} as const;

export type BusinessTypeKey = keyof typeof BUSINESS_TYPES;
export const BUSINESS_TYPE_KEYS = Object.keys(BUSINESS_TYPES) as [BusinessTypeKey, ...BusinessTypeKey[]];
