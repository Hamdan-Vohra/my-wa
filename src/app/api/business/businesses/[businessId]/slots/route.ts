import { controlDb, tenantDb } from "@/modules/business/db/clients";
import { ok, superadminRoute } from "@/modules/business/api";
import { BusinessError } from "@/modules/business/provisioning";
import { listSlots } from "@/modules/business/booking/engine";
import { addDays, isLocalDate, localParts, zonedToUtc } from "@/modules/business/booking/time";

/**
 * GET /api/business/businesses/{businessId}/slots?date=YYYY-MM-DD&days=1&facilityId=
 * Availability grid: slots of `days` local days (1–7) starting at `date` (default: today in the tenant's time zone).
 */
export const GET = superadminRoute<{ businessId: string }>(async ({ request, params }) => {
    const business = await controlDb().business.findUnique({
        where: { id: params.businessId },
        select: { id: true, name: true, tenantId: true, tenant: { select: { timezone: true, currency: true, status: true } } },
    });
    if (!business) throw new BusinessError("Business not found", 404);
    if (business.tenant.status !== "ACTIVE" && business.tenant.status !== "PAUSED") {
        throw new BusinessError(`Tenant is ${business.tenant.status}`, 409);
    }

    const q = request.nextUrl.searchParams;
    const tz = business.tenant.timezone;
    const date = q.get("date") || localParts(new Date(), tz).date;
    if (!isLocalDate(date)) throw new BusinessError("date must be YYYY-MM-DD", 400);
    const days = Number(q.get("days") || 1);
    if (!Number.isInteger(days) || days < 1 || days > 7) throw new BusinessError("days must be 1–7", 400);
    const facilityId = q.get("facilityId") || undefined;

    const db = await tenantDb(business.tenantId);
    const [facilities, slots] = await Promise.all([
        db.facility.findMany({
            where: { businessId: business.id },
            orderBy: { sortOrder: "asc" },
            select: { id: true, name: true, sport: true, isIndoor: true, isActive: true },
        }),
        listSlots(db, business.id, zonedToUtc(date, 0, tz), zonedToUtc(addDays(date, days), 0, tz), facilityId),
    ]);

    return ok({
        business: { id: business.id, name: business.name },
        timezone: tz,
        currency: business.tenant.currency,
        date,
        days,
        facilities,
        slots: slots.map((s) => ({ ...s, price: s.price.toString() })),
    });
});
