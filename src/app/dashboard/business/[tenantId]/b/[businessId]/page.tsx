"use client";

// Business Automation: edit one business after setup. English-only strings until the flow is approved (then next-intl).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatusBadge } from "@/components/business/status-badge";
import { toast } from "sonner";
import { ChevronLeft, Loader2, Plus, Save, Store, Trash2, TriangleAlert } from "lucide-react";

type Role = "OWNER" | "MANAGER" | "RECEPTION";
interface StaffRow { id?: string; name: string; phone: string; role: Role; notifyOnBooking: boolean; canVerifyPayments: boolean }
interface PaymentRow { id?: string; method: string; accountTitle: string | null; accountNumber: string | null; isActive: boolean }
interface WaSession { sessionId: string; name: string; status: string; mode: string; linkedToThisTenant: boolean }
interface Detail {
    id: string;
    name: string;
    slug: string;
    entryCode: string;
    status: "ACTIVE" | "PAUSED";
    tenant: { id: string; name: string; status: string; timezone: string; currency: string };
    waSessionId: string;
    sessions: WaSession[];
    profile: Record<string, string | null> | null;
    settings: Record<string, number> | null;
    facilities: { id: string; name: string; sport: string; isActive: boolean }[];
    paymentMethods: PaymentRow[];
    staff: StaffRow[];
}

const PAYMENT_LABELS: Record<string, string> = {
    CASH: "Cash at venue", BANK_TRANSFER: "Bank transfer", JAZZCASH: "JazzCash", EASYPAISA: "Easypaisa", CARD: "Card", OTHER: "Other",
};
const PROFILE_FIELDS = ["phone", "address", "city", "mapUrl", "description", "policiesText", "paymentInstructions"] as const;
const SETTINGS: { key: string; label: string; hint: string; min: number; max: number }[] = [
    { key: "holdTimeoutMin", label: "Hold unpaid booking (min)", hint: "How long held slots wait for payment", min: 5, max: 1440 },
    { key: "maxSlotsPerBooking", label: "Max slots per booking", hint: "Consecutive slots in one booking", min: 1, max: 12 },
    { key: "minAdvanceMin", label: "Book at least (min) ahead", hint: "0 = up to the slot's start", min: 0, max: 10080 },
    { key: "maxAdvanceDays", label: "Bookable days ahead", hint: "Slots are added or removed right away", min: 1, max: 90 },
    { key: "reminderBeforeMin", label: "Reminder before start (min)", hint: "0 = no reminder", min: 0, max: 2880 },
];

const label = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export default function BusinessEditPage() {
    const { tenantId, businessId } = useParams<{ tenantId: string; businessId: string }>();
    const [detail, setDetail] = useState<Detail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState<string | null>(null);

    // Form state, one object per card
    const [basics, setBasics] = useState({ name: "", entryCode: "", status: "ACTIVE" as "ACTIVE" | "PAUSED", waSessionId: "" });
    const [confirmPurge, setConfirmPurge] = useState(false);
    const [profile, setProfile] = useState<Record<string, string>>({});
    const [settings, setSettings] = useState<Record<string, number>>({});
    const [facilities, setFacilities] = useState<Detail["facilities"]>([]);
    const [payments, setPayments] = useState<PaymentRow[]>([]);
    const [staff, setStaff] = useState<StaffRow[]>([]);

    const apply = useCallback((d: Detail) => {
        setDetail(d);
        setBasics({ name: d.name, entryCode: d.entryCode, status: d.status, waSessionId: d.waSessionId });
        setConfirmPurge(false);
        setProfile(Object.fromEntries(PROFILE_FIELDS.map((k) => [k, d.profile?.[k] ?? ""])));
        setSettings(Object.fromEntries(SETTINGS.map((s) => [s.key, d.settings?.[s.key] ?? 0])));
        setFacilities(d.facilities);
        setPayments(d.paymentMethods.map(({ id, method, accountTitle, accountNumber, isActive }) => ({ id, method, accountTitle, accountNumber, isActive })));
        setStaff(d.staff.map(({ id, name, phone, role, notifyOnBooking, canVerifyPayments }) => ({ id, name, phone, role, notifyOnBooking, canVerifyPayments })));
    }, []);

    const load = useCallback(async () => {
        try {
            const res = await fetch(`/api/business/businesses/${businessId}`, { cache: "no-store" });
            const json = await res.json();
            if (json.status) apply(json.data);
            else setError(json.message);
        } catch {
            setError("Failed to load business");
        }
    }, [businessId, apply]);

    useEffect(() => {
        let cancelled = false;
        fetch(`/api/business/businesses/${businessId}`, { cache: "no-store" })
            .then((r) => r.json())
            .then((json) => { if (!cancelled) { if (json.status) apply(json.data); else setError(json.message); } })
            .catch(() => { if (!cancelled) setError("Failed to load business"); });
        return () => { cancelled = true; };
    }, [businessId, apply]);

    const save = async (section: string, body: object) => {
        setSaving(section);
        try {
            const res = await fetch(`/api/business/businesses/${businessId}`, {
                method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
            });
            const json = await res.json();
            if (!json.status) { toast.error(json.message); return; }
            const slots = json.data.slots as { created: number; removed: number } | null;
            toast.success(`Saved${slots ? ` · ${slots.created} slots added, ${slots.removed} removed` : ""}`);
            await load();
        } catch {
            toast.error("Request failed");
        } finally {
            setSaving(null);
        }
    };

    if (error) {
        return (
            <div className="space-y-4">
                <p className="text-muted-foreground">{error}</p>
                <Button variant="outline" asChild><Link href={`/dashboard/business/${tenantId}`}><ChevronLeft className="h-4 w-4 mr-1" /> Back</Link></Button>
            </div>
        );
    }
    if (!detail) return <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

    const target = detail.sessions.find((s) => s.sessionId === basics.waSessionId);
    const moving = basics.waSessionId !== detail.waSessionId;
    const needsPurge = moving && !!target && target.mode !== "BUSINESS";
    const codeChanged = basics.entryCode !== detail.entryCode;
    const noVerifier = staff.length > 0 && !staff.some((s) => s.canVerifyPayments);
    return (
        <div className="space-y-6">
            <div>
                <Link href={`/dashboard/business/${tenantId}`} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 mb-1">
                    <ChevronLeft className="h-3 w-3" /> {detail.tenant.name}
                </Link>
                <h1 className="text-2xl font-bold tracking-tight flex flex-wrap items-center gap-2">
                    <Store className="h-6 w-6 text-primary" /> {detail.name} <StatusBadge status={detail.status} />
                </h1>
                <p className="text-sm text-muted-foreground">
                    Each card saves on its own. Slot length, opening hours, prices, time zone and currency can&apos;t be changed here
                    because they would change slots that are already generated or booked.
                </p>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
                {/* Basics */}
                <Card>
                    <CardHeader><CardTitle className="text-base">Business</CardTitle></CardHeader>
                    <CardContent className="grid gap-3">
                        <Field label="Business name">
                            <Input value={basics.name} onChange={(e) => setBasics({ ...basics, name: e.target.value })} />
                        </Field>
                        <Field label="Entry code" hint={`Share link: wa.me/<number>?text=${basics.entryCode || "CODE"}`}>
                            <Input value={basics.entryCode} onChange={(e) => setBasics({ ...basics, entryCode: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20) })} />
                        </Field>
                        {codeChanged && <Warn>Links and QR codes with the old code <b>{detail.entryCode}</b> will no longer pick this business.</Warn>}
                        <Field label="WhatsApp number (runs the booking bot)">
                            <Select value={basics.waSessionId} onValueChange={(v) => { setBasics({ ...basics, waSessionId: v }); setConfirmPurge(false); }}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    {detail.sessions.map((s) => (
                                        <SelectItem key={s.sessionId} value={s.sessionId}>
                                            {s.name} ({s.status.toLowerCase()}){s.sessionId === detail.waSessionId ? " · current" : s.linkedToThisTenant ? " · used by this client" : ""}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                        {moving && (
                            <Warn>
                                Customers must message the new number from now on; chats with the old number stay in the history.
                                {target && target.status !== "CONNECTED" && <> <b>{target.name}</b> is not connected: scan its QR on the Sessions page.</>}
                            </Warn>
                        )}
                        {needsPurge && (
                            <label className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm cursor-pointer">
                                <Checkbox className="mt-0.5" checked={confirmPurge} onCheckedChange={(v) => setConfirmPurge(v === true)} />
                                <span>
                                    <b>{target?.name}</b> is a personal session. Switching it to business mode <b>permanently deletes</b> its stored chats,
                                    contacts, groups, labels, broadcasts and media in WA-AKG. The WhatsApp login stays connected.
                                </span>
                            </label>
                        )}
                        <div className="flex items-center justify-between rounded-lg border p-3">
                            <div>
                                <div className="text-sm font-medium">Bot active</div>
                                <div className="text-xs text-muted-foreground">Paused: the bot ignores this business; others on the number keep working.</div>
                            </div>
                            <Switch checked={basics.status === "ACTIVE"} onCheckedChange={(v) => setBasics({ ...basics, status: v ? "ACTIVE" : "PAUSED" })} />
                        </div>
                        <div className="flex justify-end">
                            <SaveBtn saving={saving}
                                section="basics"
                                disabled={(needsPurge && !confirmPurge) || basics.name.trim().length < 2 || basics.entryCode.length < 3}
                                onClick={() => save("basics", {
                                    name: basics.name, entryCode: basics.entryCode, status: basics.status,
                                    ...(moving ? { whatsapp: { waSessionId: basics.waSessionId, confirmPurge } } : {}),
                                })}
                            />
                        </div>
                    </CardContent>
                </Card>

                {/* Profile */}
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Venue details</CardTitle>
                        <CardDescription>Shown to customers by the bot.</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-3 sm:grid-cols-2">
                        <Field label="Venue phone"><Input value={profile.phone ?? ""} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} /></Field>
                        <Field label="City"><Input value={profile.city ?? ""} onChange={(e) => setProfile({ ...profile, city: e.target.value })} /></Field>
                        <Field label="Address" className="sm:col-span-2"><Input value={profile.address ?? ""} onChange={(e) => setProfile({ ...profile, address: e.target.value })} /></Field>
                        <Field label="Google Maps link" className="sm:col-span-2"><Input value={profile.mapUrl ?? ""} placeholder="https://maps.app.goo.gl/…" onChange={(e) => setProfile({ ...profile, mapUrl: e.target.value })} /></Field>
                        <Field label="Payment instructions" className="sm:col-span-2" hint="Empty = list the payment methods below with their account details">
                            <Textarea rows={3} value={profile.paymentInstructions ?? ""} onChange={(e) => setProfile({ ...profile, paymentInstructions: e.target.value })} />
                        </Field>
                        <Field label="Policies (cancellation, rules)" className="sm:col-span-2">
                            <Textarea rows={3} value={profile.policiesText ?? ""} onChange={(e) => setProfile({ ...profile, policiesText: e.target.value })} />
                        </Field>
                        <div className="sm:col-span-2 flex justify-end">
                            <SaveBtn saving={saving} section="profile" onClick={() => save("profile", { profile })} />
                        </div>
                    </CardContent>
                </Card>

                {/* Staff */}
                <Card className="lg:col-span-2">
                    <CardHeader className="flex flex-row items-start justify-between space-y-0 gap-2">
                        <div>
                            <CardTitle className="text-base">Staff</CardTitle>
                            <CardDescription>
                                These numbers get booking and payment alerts and can reply OK / NO / TODAY. International format, e.g. +923001234567.
                            </CardDescription>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => setStaff([...staff, { name: "", phone: "", role: "RECEPTION", notifyOnBooking: true, canVerifyPayments: false }])}>
                            <Plus className="h-4 w-4 mr-1" /> Add
                        </Button>
                    </CardHeader>
                    <CardContent className="space-y-2">
                        {staff.length === 0 && <p className="text-sm text-muted-foreground">No staff: nobody gets alerts and only the &quot;Message yourself&quot; chat on the bot phone can approve payments.</p>}
                        {staff.map((s, i) => {
                            const upd = (p: Partial<StaffRow>) => setStaff(staff.map((x, j) => (j === i ? { ...x, ...p } : x)));
                            return (
                                <div key={s.id ?? `new-${i}`} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_1fr_140px_auto_auto_auto] sm:items-end">
                                    <Field label="Name"><Input value={s.name} onChange={(e) => upd({ name: e.target.value })} /></Field>
                                    <Field label="WhatsApp phone"><Input value={s.phone} placeholder="+923001234567" onChange={(e) => upd({ phone: e.target.value })} /></Field>
                                    <Field label="Role">
                                        <Select value={s.role} onValueChange={(v) => upd({ role: v as Role })}>
                                            <SelectTrigger><SelectValue /></SelectTrigger>
                                            <SelectContent>{(["OWNER", "MANAGER", "RECEPTION"] as const).map((r) => <SelectItem key={r} value={r}>{label(r)}</SelectItem>)}</SelectContent>
                                        </Select>
                                    </Field>
                                    <label className="flex items-center gap-2 text-sm h-9 cursor-pointer">
                                        <Checkbox checked={s.notifyOnBooking} onCheckedChange={(v) => upd({ notifyOnBooking: v === true })} /> Alerts
                                    </label>
                                    <label className="flex items-center gap-2 text-sm h-9 cursor-pointer">
                                        <Checkbox checked={s.canVerifyPayments} onCheckedChange={(v) => upd({ canVerifyPayments: v === true })} /> Approve payments
                                    </label>
                                    <Button variant="ghost" size="icon" aria-label="Remove staff member" onClick={() => setStaff(staff.filter((_, j) => j !== i))}>
                                        <Trash2 className="h-4 w-4" />
                                    </Button>
                                </div>
                            );
                        })}
                        {noVerifier && <Warn>Nobody on the list can approve payments: customers&apos; screenshots will wait until someone approves from the bot phone&apos;s &quot;Message yourself&quot; chat.</Warn>}
                        <div className="flex justify-end">
                            <SaveBtn saving={saving} section="staff" disabled={staff.some((s) => !s.name.trim() || !s.phone.trim())} onClick={() => save("staff", { staff })} />
                        </div>
                    </CardContent>
                </Card>

                {/* Payment methods */}
                <Card>
                    <CardHeader className="flex flex-row items-start justify-between space-y-0 gap-2">
                        <div>
                            <CardTitle className="text-base">Payment methods</CardTitle>
                            <CardDescription>&quot;Cash at venue&quot; lets customers reply <i>cash</i> instead of sending a screenshot.</CardDescription>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => setPayments([...payments, { method: "BANK_TRANSFER", accountTitle: "", accountNumber: "", isActive: true }])}>
                            <Plus className="h-4 w-4 mr-1" /> Add
                        </Button>
                    </CardHeader>
                    <CardContent className="space-y-2">
                        {payments.map((p, i) => {
                            const upd = (x: Partial<PaymentRow>) => setPayments(payments.map((y, j) => (j === i ? { ...y, ...x } : y)));
                            return (
                                <div key={p.id ?? `new-${i}`} className="space-y-2 rounded-lg border p-3">
                                    <div className="flex items-center gap-2">
                                        <Select value={p.method} onValueChange={(v) => upd({ method: v })}>
                                            <SelectTrigger className="flex-1"><SelectValue /></SelectTrigger>
                                            <SelectContent>{Object.entries(PAYMENT_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                                        </Select>
                                        <Switch checked={p.isActive} onCheckedChange={(v) => upd({ isActive: v })} aria-label="Active" />
                                        <Button variant="ghost" size="icon" aria-label="Remove payment method" onClick={() => setPayments(payments.filter((_, j) => j !== i))}>
                                            <Trash2 className="h-4 w-4" />
                                        </Button>
                                    </div>
                                    {p.method !== "CASH" && (
                                        <div className="grid gap-2 sm:grid-cols-2">
                                            <Input placeholder="Account title" value={p.accountTitle ?? ""} onChange={(e) => upd({ accountTitle: e.target.value })} />
                                            <Input placeholder="Account / IBAN / mobile number" value={p.accountNumber ?? ""} onChange={(e) => upd({ accountNumber: e.target.value })} />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                        <div className="flex justify-end">
                            <SaveBtn saving={saving} section="payments" disabled={!payments.some((p) => p.isActive)} onClick={() => save("payments", { paymentMethods: payments })} />
                        </div>
                    </CardContent>
                </Card>

                {/* Booking rules + courts */}
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Booking rules &amp; courts</CardTitle>
                        <CardDescription>Apply to new bookings. A switched-off court is hidden from customers; its bookings stay.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <div className="grid gap-3 sm:grid-cols-2">
                            {SETTINGS.map((s) => (
                                <Field key={s.key} label={s.label} hint={s.hint}>
                                    <Input type="number" min={s.min} max={s.max} value={settings[s.key] ?? 0} onChange={(e) => setSettings({ ...settings, [s.key]: Number(e.target.value) })} />
                                </Field>
                            ))}
                        </div>
                        <div className="flex justify-end">
                            <SaveBtn saving={saving}
                                section="settings"
                                disabled={SETTINGS.some((s) => !Number.isInteger(settings[s.key]) || settings[s.key] < s.min || settings[s.key] > s.max)}
                                onClick={() => save("settings", { settings })}
                            />
                        </div>
                        <div className="space-y-2 border-t pt-4">
                            {facilities.map((f, i) => (
                                <div key={f.id} className="flex items-center gap-2">
                                    <Input value={f.name} onChange={(e) => setFacilities(facilities.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                                    <span className="text-xs text-muted-foreground w-20 shrink-0">{label(f.sport)}</span>
                                    <Switch checked={f.isActive} aria-label="Court active" onCheckedChange={(v) => setFacilities(facilities.map((x, j) => (j === i ? { ...x, isActive: v } : x)))} />
                                </div>
                            ))}
                            <div className="flex justify-end">
                                <SaveBtn saving={saving}
                                    section="facilities"
                                    disabled={!facilities.some((f) => f.isActive) || facilities.some((f) => !f.name.trim())}
                                    onClick={() => save("facilities", { facilities: facilities.map(({ id, name, isActive }) => ({ id, name, isActive })) })}
                                />
                            </div>
                        </div>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}

function SaveBtn({ section, saving, onClick, disabled }: { section: string; saving: string | null; onClick: () => void; disabled?: boolean }) {
    return (
        <Button size="sm" onClick={onClick} disabled={!!saving || disabled}>
            {saving === section ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />} Save
        </Button>
    );
}

function Field({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: React.ReactNode }) {
    return (
        <div className={`space-y-1.5 ${className ?? ""}`}>
            <Label className="text-xs">{label}</Label>
            {children}
            {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
        </div>
    );
}

function Warn({ children }: { children: React.ReactNode }) {
    return (
        <div className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <TriangleAlert className="h-4 w-4 mt-0.5 shrink-0 text-amber-600" />
            <span>{children}</span>
        </div>
    );
}
