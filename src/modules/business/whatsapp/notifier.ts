import { logger } from "@/lib/logger";
import { controlDb, tenantDb } from "../db/clients";
import { renderTemplate } from "./format";
import { bookingVars } from "./flow";
import type { WaPort } from "./port";
import { loadBusiness, type SessionRuntime } from "./runtime";
import { notifyCustomer } from "./staff";

/*
 * Sends due rows of notifications_queue (REMINDER, HOLD_EXPIRY) over the business's WhatsApp number.
 * Runs every minute from the booking jobs. While the number is offline, rows wait; a reminder whose
 * booking has started, or an expiry notice older than 2 h, is dropped (CANCELLED). 5 failed attempts → FAILED.
 */

const MAX_ATTEMPTS = 5;
const STALE_EXPIRY_MS = 2 * 60 * 60 * 1000;

/** Port for a connected session, or null when it's offline. Injected by the jobs (and tests). */
export type PortLookup = (waSessionId: string) => WaPort | null;

export async function sendDueNotifications(getPort: PortLookup, now = new Date()): Promise<{ sent: number; dropped: number; failed: number }> {
    const stats = { sent: 0, dropped: 0, failed: 0 };
    const tenants = await controlDb().tenant.findMany({
        where: { status: "ACTIVE" },
        select: {
            id: true, slug: true, name: true, status: true, timezone: true, currency: true,
            businesses: { where: { status: "ACTIVE" }, select: { id: true, name: true, slug: true, entryCode: true, tenantSession: { select: { waSessionId: true } } } },
        },
    });

    for (const t of tenants) {
        if (!t.businesses.length) continue;
        try {
            const db = await tenantDb(t.id);
            const due = await db.notificationQueue.findMany({
                where: { status: "PENDING", sendAt: { lte: now }, businessId: { in: t.businesses.map((b) => b.id) } },
                orderBy: { sendAt: "asc" },
                take: 100,
                include: { booking: { include: { facility: true } }, customer: true },
            });
            for (const n of due) {
                const b = t.businesses.find((x) => x.id === n.businessId)!;
                const drop = async (why: string) => {
                    await db.notificationQueue.update({ where: { id: n.id }, data: { status: "CANCELLED", lastError: why } });
                    stats.dropped++;
                };
                if (!n.booking) { await drop("no booking"); continue; }
                if (n.type === "REMINDER" && (n.booking.status !== "CONFIRMED" || n.booking.startsAt <= now)) { await drop("booking not upcoming"); continue; }
                if (n.type === "HOLD_EXPIRY" && now.getTime() - n.sendAt.getTime() > STALE_EXPIRY_MS) { await drop("too late"); continue; }
                const key = n.type === "REMINDER" ? "REMINDER" : n.type === "HOLD_EXPIRY" ? "HOLD_EXPIRED" : null;
                if (!key) { await drop(`unsupported type ${n.type}`); continue; }

                const port = getPort(b.tenantSession.waSessionId);
                if (!port) continue; // number offline: try again next minute

                try {
                    const rt: SessionRuntime = { tenant: t, businesses: [b] };
                    const biz = await loadBusiness(db, b);
                    const text = renderTemplate(biz.template(key), bookingVars(rt, biz, n.booking, n.booking.facility.name, n.customer.name));
                    await notifyCustomer(port, db, b.id, n.customer, text);
                    await db.notificationQueue.update({ where: { id: n.id }, data: { status: "SENT", sentAt: new Date(), attempts: { increment: 1 } } });
                    stats.sent++;
                } catch (e) {
                    const attempts = n.attempts + 1;
                    await db.notificationQueue.update({
                        where: { id: n.id },
                        data: { attempts, lastError: e instanceof Error ? e.message : String(e), status: attempts >= MAX_ATTEMPTS ? "FAILED" : "PENDING" },
                    });
                    if (attempts >= MAX_ATTEMPTS) stats.failed++;
                }
            }
        } catch (e) {
            logger.warn("Business", `Notifications failed for tenant ${t.slug}: ${e instanceof Error ? e.message : e}`);
        }
    }
    return stats;
}
