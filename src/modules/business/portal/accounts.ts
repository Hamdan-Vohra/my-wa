import { logger } from "@/lib/logger";
import { controlDb, tenantDb } from "../db/clients";
import { normalizePhone } from "../requests";

/**
 * Keep a client's portal logins in line with the staff lists of its businesses (plan §19.2):
 * one account per phone; a phone that left every staff list is disabled and logged out.
 * Safe to run any time; runs after setup, after staff/owner edits, and hourly with the slot job.
 */
export async function syncPortalAccounts(tenantId: string): Promise<{ added: number; updated: number; disabled: number }> {
    const ctl = controlDb();
    const result = { added: 0, updated: 0, disabled: 0 };
    const tenant = await ctl.tenant.findUnique({ where: { id: tenantId }, select: { status: true, businesses: { select: { id: true } } } });
    if (!tenant || (tenant.status !== "ACTIVE" && tenant.status !== "PAUSED")) return result;

    const db = await tenantDb(tenantId);
    const staff = tenant.businesses.length
        ? await db.staff.findMany({ where: { businessId: { in: tenant.businesses.map((b) => b.id) } } })
        : [];
    const order = { OWNER: 0, MANAGER: 1, RECEPTION: 2 } as const;
    const names = new Map<string, string>(); // phone → name (owner's name first)
    for (const s of [...staff].sort((a, b) => order[a.role] - order[b.role])) {
        const phone = normalizePhone(s.phone);
        if (phone && !names.has(phone)) names.set(phone, s.name);
    }

    const accounts = await ctl.portalAccount.findMany({ where: { tenantId } });
    const byPhone = new Map(accounts.map((a) => [a.phone, a]));
    for (const [phone, name] of names) {
        const a = byPhone.get(phone);
        if (!a) {
            await ctl.portalAccount.create({ data: { tenantId, phone, name } });
            result.added++;
        } else if (a.name !== name || a.status !== "ACTIVE") {
            await ctl.portalAccount.update({ where: { id: a.id }, data: { name, status: "ACTIVE" } });
            result.updated++;
        }
    }
    const gone = accounts.filter((a) => a.status === "ACTIVE" && !names.has(a.phone)).map((a) => a.id);
    if (gone.length) {
        await ctl.$transaction([
            ctl.portalAccount.updateMany({ where: { id: { in: gone } }, data: { status: "DISABLED" } }),
            ctl.portalSession.deleteMany({ where: { accountId: { in: gone } } }),
        ]);
        result.disabled = gone.length;
    }
    return result;
}

/** Same, never throwing: for hooks after edits. */
export async function syncPortalAccountsQuietly(tenantId: string) {
    try {
        return await syncPortalAccounts(tenantId);
    } catch (e) {
        logger.warn("Business", `Portal account sync failed for ${tenantId}: ${e instanceof Error ? e.message : e}`);
        return null;
    }
}
