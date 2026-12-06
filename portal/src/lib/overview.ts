import type { TenantClient } from "@/modules/business/db/clients";
import { addDays, localParts, zonedToUtc } from "@/modules/business/booking/time";

/** Today's numbers for one business, in the client's time zone. */
export async function overview(db: TenantClient, businessId: string, timeZone: string, now = new Date()) {
    const today = localParts(now, timeZone).date;
    const from = zonedToUtc(today, 0, timeZone);
    const to = zonedToUtc(addDays(today, 1), 0, timeZone);
    const live = { in: ["PENDING", "CONFIRMED", "COMPLETED"] as ("PENDING" | "CONFIRMED" | "COMPLETED")[] };

    const [bookingsToday, revenueToday, pendingPayments, chatsToday, newCustomers, upcoming] = await Promise.all([
        db.booking.count({ where: { businessId, startsAt: { gte: from, lt: to }, status: live } }),
        db.booking.aggregate({ where: { businessId, startsAt: { gte: from, lt: to }, status: { in: ["CONFIRMED", "COMPLETED"] } }, _sum: { totalAmount: true } }),
        db.payment.count({ where: { status: "PENDING", booking: { businessId } } }),
        db.conversation.count({ where: { businessId, lastMessageAt: { gte: from, lt: to } } }),
        db.customer.count({ where: { businessId, createdAt: { gte: from, lt: to } } }),
        db.booking.findMany({
            where: { businessId, endsAt: { gt: now }, status: { in: ["PENDING", "CONFIRMED"] } },
            orderBy: { startsAt: "asc" },
            take: 8,
            select: {
                id: true, bookingCode: true, startsAt: true, endsAt: true, status: true, paymentStatus: true, totalAmount: true,
                customer: { select: { name: true, phone: true } },
                facility: { select: { name: true } },
            },
        }),
    ]);
    return {
        today,
        bookingsToday,
        revenueToday: Number(revenueToday._sum.totalAmount ?? 0),
        pendingPayments,
        chatsToday,
        newCustomers,
        upcoming: upcoming.map((b) => ({ ...b, totalAmount: Number(b.totalAmount) })),
    };
}
