import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { waManager } from "@/modules/whatsapp/manager";
import { controlDb, tenantDb } from "@/modules/business/db/clients";
import { socketPort } from "@/modules/business/router";
import { samePhone } from "@/modules/business/whatsapp/format";
import { checkInternalSecret, INTERNAL_SECRET_HEADER, internalSecret, type InternalSendResult } from "@/modules/business/portal/internal";

/*
 * POST /api/internal/business/send: the business portal's only way to send WhatsApp messages (plan §19.1).
 * Not for browsers: requires the x-portal-secret header. A message goes out only
 *   - from a WhatsApp number linked to one of the given businesses of that client, and
 *   - to that business's staff (audience STAFF: login codes) or an existing customer (CUSTOMER).
 */

const schema = z.object({
    tenantId: z.string().min(1).max(191),
    businessIds: z.array(z.string().min(1).max(191)).min(1).max(20),
    to: z.string().regex(/^[1-9]\d{9,14}$/),
    text: z.string().min(1).max(4000),
    audience: z.enum(["STAFF", "CUSTOMER"]),
});

const reply = (body: InternalSendResult | { error: string }, status = 200) => NextResponse.json(body, { status });

export async function POST(request: NextRequest) {
    if (!internalSecret()) return reply({ error: "Portal integration is not configured" }, 503);
    if (!checkInternalSecret(request.headers.get(INTERNAL_SECRET_HEADER))) return reply({ error: "Forbidden" }, 403);

    let body: z.infer<typeof schema>;
    try {
        body = schema.parse(await request.json());
    } catch {
        return reply({ error: "Invalid request" }, 400);
    }

    try {
        const tenant = await controlDb().tenant.findUnique({ where: { id: body.tenantId }, select: { status: true } });
        if (!tenant || (tenant.status !== "ACTIVE" && tenant.status !== "PAUSED")) return reply({ sent: false, reason: "not_allowed" });
        const businesses = await controlDb().business.findMany({
            where: { id: { in: body.businessIds }, tenantId: body.tenantId },
            select: { id: true, tenantSession: { select: { waSessionId: true } } },
        });
        const db = await tenantDb(body.tenantId);
        const jid = `${body.to}@s.whatsapp.net`;
        let allowedAny = false;

        for (const id of body.businessIds) {
            const b = businesses.find((x) => x.id === id);
            if (!b) continue;
            const allowed = body.audience === "STAFF"
                ? (await db.staff.findMany({ where: { businessId: b.id }, select: { phone: true } })).some((s) => samePhone(s.phone, body.to))
                : !!(await db.customer.findFirst({ where: { businessId: b.id, OR: [{ waJid: jid }, { phone: body.to }] }, select: { id: true } }));
            if (!allowed) continue;
            allowedAny = true;
            const inst = waManager.getInstance(b.tenantSession.waSessionId);
            if (!inst?.socket || inst.status !== "CONNECTED") continue;
            const waMessageId = await socketPort(inst.socket, b.tenantSession.waSessionId).sendText(jid, body.text);
            return reply({ sent: true, businessId: b.id, waMessageId: waMessageId ?? undefined });
        }
        return reply({ sent: false, reason: allowedAny ? "offline" : "not_allowed" });
    } catch (e) {
        logger.error("Business", `Internal send failed: ${e instanceof Error ? e.message : e}`);
        return reply({ error: "Internal error" }, 500);
    }
}
