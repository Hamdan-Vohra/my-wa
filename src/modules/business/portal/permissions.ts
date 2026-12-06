/**
 * What a portal user may do in one business (plan §19.3). Client-safe: no server imports.
 * Roles come from the business's staff list; "approve payments" is a per-person flag.
 */

export type StaffRole = "OWNER" | "MANAGER" | "RECEPTION";

export interface BusinessAccess {
    id: string;
    name: string;
    slug: string;
    status: string;
    role: StaffRole;
    canVerifyPayments: boolean;
}

export type Permission =
    | "bookings.view"
    | "bookings.manage"
    | "payments.verify"
    | "customers.view"
    | "chats.view"
    | "chats.reply"
    | "analytics.view"
    | "settings.manage";

const BY_ROLE: Record<StaffRole, Permission[]> = {
    OWNER: ["bookings.view", "bookings.manage", "payments.verify", "customers.view", "chats.view", "chats.reply", "analytics.view", "settings.manage"],
    MANAGER: ["bookings.view", "bookings.manage", "customers.view", "chats.view", "chats.reply", "analytics.view"],
    RECEPTION: ["bookings.view", "bookings.manage"],
};

export function can(access: Pick<BusinessAccess, "role" | "canVerifyPayments"> | null | undefined, permission: Permission): boolean {
    if (!access) return false;
    if (permission === "payments.verify") return access.role === "OWNER" || access.canVerifyPayments;
    return BY_ROLE[access.role].includes(permission);
}

const RANK: Record<StaffRole, number> = { OWNER: 3, MANAGER: 2, RECEPTION: 1 };

/** Several staff rows for the same phone in one business: the strongest role wins, flags add up. */
export function mergeAccess(rows: { role: StaffRole; canVerifyPayments: boolean }[]): { role: StaffRole; canVerifyPayments: boolean } | null {
    if (!rows.length) return null;
    const role = rows.reduce<StaffRole>((best, r) => (RANK[r.role] > RANK[best] ? r.role : best), rows[0].role);
    return { role, canVerifyPayments: rows.some((r) => r.canVerifyPayments) };
}

export const ROLE_LABELS: Record<StaffRole, string> = { OWNER: "Owner", MANAGER: "Manager", RECEPTION: "Reception" };
