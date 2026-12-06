import { prisma } from "@/lib/prisma";
import { SESSION_MODE } from "@/lib/session-access";
import { controlDb, tenantDb, type TenantClient } from "./db/clients";
import { isRunInProgress } from "./db/provisioner";
import { BusinessError, eligibleSessions } from "./provisioning";
import { setSessionMode } from "./session-mode";
import type { BusinessPatch, TenantPatch } from "./requests";
import { syncBusinessSlots } from "./booking/engine";
import { windowEnd } from "./booking/slots";
import { samePhone } from "./whatsapp/format";
import { invalidateSessionRuntime } from "./whatsapp/runtime";
import { syncPortalAccountsQuietly } from "./portal/accounts";

/*
 * Editing a client and its businesses after setup. Only fields that are safe to change on a live business:
 * names, contact details, entry code, WhatsApp number, profile, booking rules that don't touch the slot
 * grid, payment methods, staff and court names. Slot duration, opening hours, prices, time zone and
 * currency are not editable here: they would invalidate already generated slots and booked prices.
 */

const hasDb = (status: string) => status === "ACTIVE" || status === "PAUSED";

// ───────────── client (tenant) ─────────────

/**
 * Update the client's name and contact details. With syncOwner (default), the OWNER entry of every
 * business's staff list follows the contact name and phone: rows matching the old phone (or old name)
 * are updated; a business with no such row gets one when a phone is set.
 */
export async function updateTenant(tenantId: string, patch: TenantPatch) {
    const db = controlDb();
    const tenant = await db.tenant.findUnique({ where: { id: tenantId }, include: { businesses: { select: { id: true } } } });
    if (!tenant) throw new BusinessError("Tenant not found", 404);
    const { status, syncOwner, ...fields } = patch;
    if (status && !hasDb(tenant.status)) throw new BusinessError(`A ${tenant.status} tenant can't be paused or resumed`, 409);

    const data = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    const updated = await db.tenant.update({
        where: { id: tenant.id },
        data: { ...data, ...(status ? { status } : {}) },
        omit: { dbPasswordEnc: true },
    });

    const owner = { updated: 0, added: 0 };
    const contactChanged =
        (fields.contactName !== undefined && fields.contactName !== tenant.contactName) ||
        (fields.contactPhone !== undefined && fields.contactPhone !== tenant.contactPhone);
    if (syncOwner !== false && contactChanged && hasDb(tenant.status) && tenant.businesses.length) {
        const tdb = await tenantDb(tenant.id);
        const name = updated.contactName || updated.name;
        const phone = updated.contactPhone;
        for (const b of tenant.businesses) {
            const owners = await tdb.staff.findMany({ where: { businessId: b.id, role: "OWNER" } });
            const mine = owners.filter(
                (s) => (tenant.contactPhone && samePhone(s.phone, tenant.contactPhone)) || (tenant.contactName && s.name === tenant.contactName) || s.name === tenant.name
            );
            if (mine.length) {
                await tdb.staff.updateMany({ where: { id: { in: mine.map((s) => s.id) } }, data: { name, ...(phone ? { phone } : {}) } });
                owner.updated += mine.length;
            } else if (phone && !owners.some((s) => samePhone(s.phone, phone))) {
                await tdb.staff.create({ data: { businessId: b.id, name, phone, role: "OWNER", canVerifyPayments: true, notifyOnBooking: true } });
                owner.added++;
            }
        }
        await tdb.auditLog.create({ data: { actor: "ADMIN", action: "UPDATE_OWNER", entity: "tenant", entityId: tenant.id, data: { ...owner } } });
        await syncPortalAccountsQuietly(tenant.id);
    }
    invalidateSessionRuntime(); // pause/resume reaches the bot immediately
    return { tenant: updated, owner };
}

/**
 * Unlink a WhatsApp number that no business uses any more. With release, it goes back to personal mode
 * (it starts storing chats in WA-AKG again from now on).
 */
export async function unlinkSession(tenantId: string, waSessionId: string, release: boolean) {
    const db = controlDb();
    const link = await db.tenantSession.findUnique({ where: { waSessionId }, include: { _count: { select: { businesses: true } }, tenant: true } });
    if (!link || link.tenantId !== tenantId) throw new BusinessError("That WhatsApp number isn't linked to this client", 404);
    if (link._count.businesses) throw new BusinessError("A business still uses this number: move it to another number first", 409);
    await db.tenantSession.delete({ where: { id: link.id } });
    if (hasDb(link.tenant.status)) {
        await (await tenantDb(tenantId)).sessionRoute.deleteMany({ where: { waSessionId } });
    }
    invalidateSessionRuntime(waSessionId);
    if (release) await setSessionMode(waSessionId, SESSION_MODE.PERSONAL);
    return { unlinked: waSessionId, released: release };
}

// ───────────── business ─────────────

async function loadEditable(businessId: string) {
    const business = await controlDb().business.findUnique({
        where: { id: businessId },
        include: {
            tenant: { select: { id: true, name: true, slug: true, status: true, timezone: true, currency: true } },
            tenantSession: { select: { id: true, waSessionId: true } },
        },
    });
    if (!business) throw new BusinessError("Business not found", 404);
    if (!hasDb(business.tenant.status)) throw new BusinessError(`Tenant is ${business.tenant.status}; finish or retry its setup first`, 409);
    return business;
}

/** Everything the edit page shows, plus the WhatsApp numbers the business can be moved to. */
export async function getBusinessDetail(businessId: string, userId: string) {
    const business = await loadEditable(businessId);
    const db = await tenantDb(business.tenantId);
    const [profile, settings, facilities, paymentMethods, staff, sessions] = await Promise.all([
        db.businessProfile.findUnique({ where: { businessId } }),
        db.slotSettings.findUnique({ where: { businessId } }),
        db.facility.findMany({ where: { businessId }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, sport: true, isActive: true } }),
        db.paymentMethod.findMany({ where: { businessId }, orderBy: { method: "asc" } }),
        db.staff.findMany({ where: { businessId }, orderBy: [{ role: "asc" }, { name: "asc" }] }),
        eligibleSessions(userId, business.tenantId),
    ]);
    // The current number may be owned by another admin: still show it
    const current = sessions.find((s) => s.sessionId === business.tenantSession.waSessionId)
        ?? await prisma.session.findUnique({ where: { sessionId: business.tenantSession.waSessionId }, select: { sessionId: true, name: true, status: true, mode: true } })
            .then((s) => (s ? { ...s, linkedToThisTenant: true } : null));
    return {
        id: business.id,
        name: business.name,
        slug: business.slug,
        entryCode: business.entryCode,
        status: business.status,
        businessType: business.businessType,
        tenant: business.tenant,
        waSessionId: business.tenantSession.waSessionId,
        sessions: current && !sessions.some((s) => s.sessionId === current.sessionId) ? [current, ...sessions] : sessions,
        profile,
        settings,
        facilities,
        paymentMethods,
        staff,
    };
}

/** Replace a list: update rows with a known id, create the rest, delete rows that are gone. */
function diffList<T extends { id?: string }>(existing: { id: string }[], next: T[]) {
    const known = new Set(existing.map((r) => r.id));
    for (const r of next) if (r.id && !known.has(r.id)) throw new BusinessError(`Unknown row id ${r.id}`, 400);
    const keep = new Set(next.filter((r) => r.id).map((r) => r.id as string));
    return {
        update: next.filter((r): r is T & { id: string } => !!r.id),
        create: next.filter((r) => !r.id),
        remove: existing.filter((r) => !keep.has(r.id)).map((r) => r.id),
    };
}

export async function updateBusiness(businessId: string, patch: BusinessPatch, userId: string) {
    const cdb = controlDb();
    const business = await loadEditable(businessId);
    const { tenant } = business;
    if (isRunInProgress(tenant.id)) throw new BusinessError("A setup run is in progress for this client", 409);
    const db = await tenantDb(tenant.id);
    const changes: string[] = [];

    // ── validate everything before writing anything ──
    const entryCode = patch.entryCode ?? business.entryCode;
    let target = business.tenantSession; // WhatsApp link the business ends up on
    let linkNew: { waSessionId: string; name: string; mode: string } | null = null;
    if (patch.whatsapp && patch.whatsapp.waSessionId !== business.tenantSession.waSessionId) {
        const { waSessionId, confirmPurge } = patch.whatsapp;
        const s = (await eligibleSessions(userId, tenant.id)).find((x) => x.sessionId === waSessionId);
        if (!s) throw new BusinessError("That WhatsApp session is not yours or already belongs to another client", 409);
        if (s.mode !== SESSION_MODE.BUSINESS && !confirmPurge) {
            throw new BusinessError("Confirm that the number's stored chats, contacts and media will be deleted", 400);
        }
        const existing = await cdb.tenantSession.findUnique({ where: { waSessionId }, select: { id: true, waSessionId: true } });
        if (existing) target = existing;
        else linkNew = { waSessionId, name: s.name, mode: s.mode };
    }
    if (entryCode !== business.entryCode || target.id !== business.tenantSession.id) {
        const clash = target.id
            ? await cdb.business.findFirst({ where: { tenantSessionId: target.id, entryCode, NOT: { id: business.id } }, select: { name: true } })
            : null;
        if (clash && !linkNew) throw new BusinessError(`Entry code ${entryCode} is already used by "${clash.name}" on that WhatsApp number`, 409);
    }

    let facilityUpdates: NonNullable<BusinessPatch["facilities"]> = [];
    if (patch.facilities) {
        const existing = await db.facility.findMany({ where: { businessId }, select: { id: true, isActive: true } });
        const byId = new Map(existing.map((f) => [f.id, f]));
        for (const f of patch.facilities) if (!byId.has(f.id)) throw new BusinessError(`Unknown court id ${f.id}`, 400);
        const sent = new Map(patch.facilities.map((f) => [f.id, f.isActive]));
        if (!existing.some((f) => sent.get(f.id) ?? f.isActive)) throw new BusinessError("Keep at least one court active", 400);
        facilityUpdates = patch.facilities;
    }

    const [oldSettings, oldPayments, oldStaff] = await Promise.all([
        db.slotSettings.findUnique({ where: { businessId } }),
        patch.paymentMethods ? db.paymentMethod.findMany({ where: { businessId }, select: { id: true } }) : [],
        patch.staff ? db.staff.findMany({ where: { businessId }, select: { id: true } }) : [],
    ]);
    const payments = patch.paymentMethods ? diffList(oldPayments, patch.paymentMethods) : null;
    const staff = patch.staff ? diffList(oldStaff, patch.staff) : null;
    if (patch.paymentMethods && !patch.paymentMethods.some((p) => p.isActive)) throw new BusinessError("Keep at least one payment method active", 400);

    // ── tenant database (one transaction) ──
    await db.$transaction(async (tx) => {
        if (patch.profile) {
            const p = Object.fromEntries(Object.entries(patch.profile).filter(([, v]) => v !== undefined));
            await tx.businessProfile.upsert({ where: { businessId }, create: { businessId, ...p }, update: p });
            changes.push("profile");
        }
        if (patch.settings && Object.keys(patch.settings).length) {
            await tx.slotSettings.upsert({ where: { businessId }, create: { businessId, ...patch.settings }, update: patch.settings });
            changes.push("booking rules");
        }
        for (const f of facilityUpdates) await tx.facility.update({ where: { id: f.id }, data: { name: f.name, isActive: f.isActive } });
        if (facilityUpdates.length) changes.push("courts");
        if (payments) {
            if (payments.remove.length) await tx.paymentMethod.deleteMany({ where: { id: { in: payments.remove }, businessId } });
            for (const { id, ...p } of payments.update) await tx.paymentMethod.update({ where: { id }, data: p });
            if (payments.create.length) await tx.paymentMethod.createMany({ data: payments.create.map((p) => ({ businessId, method: p.method, accountTitle: p.accountTitle, accountNumber: p.accountNumber, isActive: p.isActive })) });
            changes.push("payment methods");
        }
        if (staff) {
            if (staff.remove.length) await tx.staff.deleteMany({ where: { id: { in: staff.remove }, businessId } });
            for (const { id, ...s } of staff.update) await tx.staff.update({ where: { id }, data: s });
            if (staff.create.length) await tx.staff.createMany({ data: staff.create.map((s) => ({ businessId, name: s.name, phone: s.phone, role: s.role, notifyOnBooking: s.notifyOnBooking, canVerifyPayments: s.canVerifyPayments })) });
            changes.push("staff");
        }
        await tx.auditLog.create({
            data: { businessId, actor: userId, action: "UPDATE_BUSINESS", entity: "business", entityId: businessId, data: { sections: Object.keys(patch) } },
        });
    });

    // ── WhatsApp number: link (business mode, purges stored chats) before moving ──
    if (linkNew) {
        const created = await cdb.tenantSession.create({ data: { tenantId: tenant.id, waSessionId: linkNew.waSessionId, label: linkNew.name } });
        target = { id: created.id, waSessionId: created.waSessionId };
        await setSessionMode(linkNew.waSessionId, SESSION_MODE.BUSINESS);
    }

    // ── control database ──
    const control: { name?: string; entryCode?: string; status?: "ACTIVE" | "PAUSED"; tenantSessionId?: string } = {};
    if (patch.name && patch.name !== business.name) control.name = patch.name;
    if (entryCode !== business.entryCode) control.entryCode = entryCode;
    if (patch.status && patch.status !== business.status) control.status = patch.status;
    if (target.id !== business.tenantSession.id) control.tenantSessionId = target.id;
    if (Object.keys(control).length) {
        await cdb.business.update({ where: { id: businessId }, data: control });
        if (control.name) changes.push("name");
        if (control.entryCode) changes.push("entry code");
        if (control.status) changes.push(control.status === "PAUSED" ? "paused" : "resumed");
        if (control.tenantSessionId) changes.push("WhatsApp number");
    }
    invalidateSessionRuntime(business.tenantSession.waSessionId);
    invalidateSessionRuntime(target.waSessionId);
    if (staff) await syncPortalAccountsQuietly(tenant.id);

    // ── slots: courts switched on or a longer window need new slots; a shorter window drops free ones ──
    const status = control.status ?? business.status;
    const reactivated = facilityUpdates.length > 0;
    const windowChanged = patch.settings?.maxAdvanceDays !== undefined && patch.settings.maxAdvanceDays !== oldSettings?.maxAdvanceDays;
    let slots: { created: number; removed: number } | null = null;
    if (tenant.status === "ACTIVE" && status === "ACTIVE" && (reactivated || windowChanged)) {
        const r = await syncBusinessSlots(db, businessId, tenant.timezone);
        let removed = r.removed;
        if (windowChanged) removed += await dropSlotsBeyondWindow(db, businessId, tenant.timezone, patch.settings!.maxAdvanceDays!);
        slots = { created: r.created, removed };
    }

    return { changes, slots };
}

async function dropSlotsBeyondWindow(db: TenantClient, businessId: string, timeZone: string, maxAdvanceDays: number) {
    const end = windowEnd(new Date(), timeZone, maxAdvanceDays);
    const r = await db.slot.deleteMany({ where: { businessId, startsAt: { gte: end }, status: { in: ["AVAILABLE", "BLOCKED"] }, bookingId: null } });
    return r.count;
}
