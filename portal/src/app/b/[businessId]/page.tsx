import { notFound, redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { can } from "@/modules/business/portal/permissions";
import { formatDate, formatMoney, formatRange, formatLocalDate } from "@/modules/business/whatsapp/format";
import { businessContext, currentUser } from "@portal/lib/auth";
import { overview } from "@portal/lib/overview";

export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = { PENDING: "Waiting for payment", CONFIRMED: "Confirmed" };
const PAY: Record<string, string> = { UNPAID: "unpaid", PARTIAL: "part paid", PAID: "paid", REFUNDED: "refunded" };

export default async function OverviewPage({ params }: { params: Promise<{ businessId: string }> }) {
    const user = await currentUser();
    if (!user) redirect("/login");
    const ctx = await businessContext(user, (await params).businessId);
    if (!ctx) notFound();
    const { timezone: tz, currency } = user.tenant;
    const o = await overview(ctx.db, ctx.access.id, tz);
    const showMoney = can(ctx.access, "analytics.view");

    const stats = [
        { label: "Bookings today", value: String(o.bookingsToday) },
        ...(showMoney ? [{ label: "Confirmed revenue today", value: formatMoney(o.revenueToday, currency) }] : []),
        { label: "Payments to check", value: String(o.pendingPayments), hint: can(ctx.access, "payments.verify") ? "Reply OK / NO on WhatsApp for now" : undefined },
        ...(can(ctx.access, "chats.view") ? [{ label: "Chats today", value: String(o.chatsToday) }, { label: "New customers today", value: String(o.newCustomers) }] : []),
    ];

    return (
        <div className="space-y-6">
            <div>
                <h1 className="text-2xl font-bold">Today</h1>
                <p className="text-sm text-muted-foreground">{formatLocalDate(o.today)} · {tz}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {stats.map((s) => (
                    <Card key={s.label}>
                        <CardHeader className="pb-2"><CardDescription>{s.label}</CardDescription></CardHeader>
                        <CardContent>
                            <div className="text-2xl font-semibold">{s.value}</div>
                            {s.hint && <p className="mt-1 text-xs text-muted-foreground">{s.hint}</p>}
                        </CardContent>
                    </Card>
                ))}
            </div>
            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Next bookings</CardTitle>
                    <CardDescription>The full grid and list arrive with phase 6b.</CardDescription>
                </CardHeader>
                <CardContent>
                    {o.upcoming.length === 0 && <p className="text-sm text-muted-foreground">No upcoming bookings.</p>}
                    <ul className="divide-y">
                        {o.upcoming.map((b) => (
                            <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                                <div className="min-w-0">
                                    <div className="font-medium">{formatDate(b.startsAt, tz)} · {formatRange(b.startsAt, b.endsAt, tz)} · {b.facility.name}</div>
                                    <div className="text-xs text-muted-foreground truncate">
                                        {b.customer.name ?? "Customer"}{b.customer.phone ? ` · +${b.customer.phone}` : ""} · <span className="font-mono">{b.bookingCode}</span>
                                    </div>
                                </div>
                                <div className="text-right text-xs">
                                    <div className={b.status === "CONFIRMED" ? "text-green-600" : "text-amber-600"}>{STATUS[b.status] ?? b.status}</div>
                                    <div className="text-muted-foreground">{formatMoney(b.totalAmount, currency)} · {PAY[b.paymentStatus]}</div>
                                </div>
                            </li>
                        ))}
                    </ul>
                </CardContent>
            </Card>
        </div>
    );
}
