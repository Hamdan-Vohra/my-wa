import cron from "node-cron";
import { logger } from "@/lib/logger";
import { controlDb, tenantDb } from "../db/clients";
import { completePastBookings, releaseExpiredHolds, syncBusinessSlots } from "./engine";
import { sendDueNotifications } from "../whatsapp/notifier";
import type { WaPort } from "../whatsapp/port";
import { syncPortalAccountsQuietly } from "../portal/accounts";

/*
 * Background jobs for the booking engine (plan §7), on the existing node-cron.
 *   every minute     release expired holds (ACTIVE and PAUSED tenants), then send due WhatsApp
 *                    notifications (reminders, hold-expired notices) for ACTIVE tenants
 *   hourly at :05    create slots for the booking window, delete past free slots, complete ended bookings,
 *                    sync portal logins with the staff lists
 *                    (hourly instead of nightly so a restart or a missed run never leaves gaps)
 * A run is skipped if the previous one of the same job is still going. One tenant failing doesn't stop
 * the others.
 */

const g = globalThis as unknown as { __bizJobsStarted?: boolean; __bizJobBusy?: Record<string, boolean> };

async function exclusive(name: string, fn: () => Promise<void>) {
    g.__bizJobBusy ??= {};
    if (g.__bizJobBusy[name]) return;
    g.__bizJobBusy[name] = true;
    try {
        await fn();
    } catch (e) {
        logger.error("Business", `Job ${name} failed: ${e instanceof Error ? e.message : e}`);
    } finally {
        g.__bizJobBusy[name] = false;
    }
}

/** Expire holds for every tenant. Returns { tenantSlug: expiredCount } for tenants that had any. */
export async function runHoldExpiryJob(now = new Date()): Promise<Record<string, number>> {
    const tenants = await controlDb().tenant.findMany({ where: { status: { in: ["ACTIVE", "PAUSED"] } }, select: { id: true, slug: true } });
    const result: Record<string, number> = {};
    for (const t of tenants) {
        try {
            const n = await releaseExpiredHolds(await tenantDb(t.id), now);
            if (n) result[t.slug] = n;
        } catch (e) {
            logger.warn("Business", `Hold expiry failed for tenant ${t.slug}: ${e instanceof Error ? e.message : e}`);
        }
    }
    return result;
}

/** Port for a connected WhatsApp session (the manager is imported lazily: it pulls in the whole WA layer). */
async function connectedPort(): Promise<(waSessionId: string) => WaPort | null> {
    const [{ waManager }, { socketPort }] = await Promise.all([import("@/modules/whatsapp/manager"), import("../router")]);
    return (waSessionId) => {
        const inst = waManager.getInstance(waSessionId);
        return inst?.socket && inst.status === "CONNECTED" ? socketPort(inst.socket, waSessionId) : null;
    };
}

/** Sync slots of every ACTIVE business of ACTIVE tenants, and complete ended bookings. */
export async function runSlotJob(now = new Date()) {
    const tenants = await controlDb().tenant.findMany({
        where: { status: "ACTIVE" },
        select: { id: true, slug: true, timezone: true, businesses: { where: { status: "ACTIVE", businessType: "SPORTS_BOOKING" }, select: { id: true, slug: true } } },
    });
    const summary: { tenant: string; business: string; created: number; blocked: number; removed: number }[] = [];
    for (const t of tenants) {
        try {
            const db = await tenantDb(t.id);
            for (const b of t.businesses) {
                const r = await syncBusinessSlots(db, b.id, t.timezone, now);
                summary.push({ tenant: t.slug, business: b.slug, ...r });
            }
            await completePastBookings(db, now);
            await syncPortalAccountsQuietly(t.id);
        } catch (e) {
            logger.warn("Business", `Slot job failed for tenant ${t.slug}: ${e instanceof Error ? e.message : e}`);
        }
    }
    return summary;
}

/** Schedule the jobs once per process, and run a slot sync right away. */
export function startBookingJobs() {
    if (g.__bizJobsStarted) return;
    g.__bizJobsStarted = true;

    cron.schedule("* * * * *", () =>
        exclusive("holds", async () => {
            const r = await runHoldExpiryJob();
            const total = Object.values(r).reduce((a, b) => a + b, 0);
            if (total) logger.info("Business", `Released ${total} expired hold(s)`);
            const n = await sendDueNotifications(await connectedPort());
            if (n.sent || n.failed) logger.info("Business", `Notifications: ${n.sent} sent, ${n.failed} failed, ${n.dropped} dropped`);
        })
    );
    const slots = () =>
        exclusive("slots", async () => {
            const r = await runSlotJob();
            const created = r.reduce((a, x) => a + x.created, 0);
            if (created) logger.info("Business", `Created ${created} new slot(s) across ${r.length} business(es)`);
        });
    cron.schedule("5 * * * *", slots);
    void slots();
    logger.info("Business", "Booking jobs scheduled (holds every minute, slots hourly)");
}
