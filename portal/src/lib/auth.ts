import { cookies } from "next/headers";
import { controlDb, tenantDb, type TenantClient } from "@/modules/business/db/clients";
import { samePhone } from "@/modules/business/whatsapp/format";
import { mergeAccess, type BusinessAccess, type StaffRole } from "@/modules/business/portal/permissions";
import { findSession, SESSION_COOKIE } from "./session";

/*
 * Who is logged in and what they may see (plan §19.3). The client comes from the session, never from
 * the request. Staff rows are read on every request, so removing someone from a staff list (or pausing
 * nothing but deleting the client) cuts access at once.
 */

export interface PortalUser {
    accountId: string;
    sessionId: string;
    name: string;
    phone: string;
    hasPassword: boolean;
    tenant: { id: string; name: string; slug: string; status: string; timezone: string; currency: string };
    businesses: BusinessAccess[];
}

export async function loadPortalUser(token: string | undefined | null): Promise<PortalUser | null> {
    const session = await findSession(token);
    if (!session) return null;
    const account = await controlDb().portalAccount.findUnique({
        where: { id: session.accountId },
        include: {
            tenant: {
                select: {
                    id: true, name: true, slug: true, status: true, timezone: true, currency: true,
                    businesses: { orderBy: { createdAt: "asc" }, select: { id: true, name: true, slug: true, status: true } },
                },
            },
        },
    });
    if (!account || account.status !== "ACTIVE") return null;
    const { businesses: all, ...tenant } = account.tenant;
    if (tenant.status !== "ACTIVE" && tenant.status !== "PAUSED") return null;

    const db = await tenantDb(tenant.id);
    const staff = all.length
        ? await db.staff.findMany({ where: { businessId: { in: all.map((b) => b.id) } }, select: { businessId: true, phone: true, role: true, canVerifyPayments: true } })
        : [];
    const mine = staff.filter((s) => samePhone(s.phone, account.phone));
    const businesses: BusinessAccess[] = [];
    for (const b of all) {
        const access = mergeAccess(mine.filter((s) => s.businessId === b.id).map((s) => ({ role: s.role as StaffRole, canVerifyPayments: s.canVerifyPayments })));
        if (access) businesses.push({ ...b, ...access });
    }
    if (!businesses.length) return null;

    return {
        accountId: account.id,
        sessionId: session.id,
        name: account.name,
        phone: account.phone,
        hasPassword: !!account.passwordHash,
        tenant,
        businesses,
    };
}

/** For server components and route handlers: the user behind the request's session cookie. */
export async function currentUser(): Promise<PortalUser | null> {
    const jar = await cookies();
    return loadPortalUser(jar.get(SESSION_COOKIE)?.value);
}

/** The user's access to one business, with its tenant database; null when they have none. */
export async function businessContext(user: PortalUser, businessId: string): Promise<{ access: BusinessAccess; db: TenantClient } | null> {
    const access = user.businesses.find((b) => b.id === businessId);
    if (!access) return null;
    return { access, db: await tenantDb(user.tenant.id) };
}
