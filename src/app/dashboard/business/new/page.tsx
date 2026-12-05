"use client";

// Business Automation wizard: new tenant + first business, or (?tenantId=) a new business for a tenant.
// Strings are English-only until the flow is approved, then they move to next-intl.

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { StepList, useRun, type RunStep } from "@/components/business/run-progress";
import { toast } from "sonner";
import {
    Building2, Trophy, Scissors, Stethoscope, UtensilsCrossed, Check, ChevronLeft, ChevronRight,
    Plus, Trash2, Rocket, Loader2, CircleCheck, TriangleAlert, RotateCcw,
} from "lucide-react";

type BusinessTypeKey = "SPORTS_BOOKING" | "SALON" | "CLINIC" | "RESTAURANT";

const BUSINESS_TYPES: { key: BusinessTypeKey; title: string; description: string; icon: React.ElementType; available: boolean }[] = [
    { key: "SPORTS_BOOKING", title: "Sports Indoor / Ground Booking", description: "24/7 court & ground slots, WhatsApp booking, payments and reminders.", icon: Trophy, available: true },
    { key: "SALON", title: "Salon & Spa", description: "Appointments per stylist and service.", icon: Scissors, available: false },
    { key: "CLINIC", title: "Clinic", description: "Doctor schedules and patient appointments.", icon: Stethoscope, available: false },
    { key: "RESTAURANT", title: "Restaurant", description: "Table reservations and orders.", icon: UtensilsCrossed, available: false },
];

const SPORTS = ["FUTSAL", "CRICKET", "PADEL", "BADMINTON", "TENNIS", "BASKETBALL", "OTHER"] as const;
const PAYMENT_METHODS = ["CASH", "BANK_TRANSFER", "JAZZCASH", "EASYPAISA", "CARD"] as const;
const STEPS = ["Business type", "Details", "Configuration", "Review & automate"] as const;

const TENANT_STEP_KEYS = ["create_database", "create_db_user", "apply_migrations", "verify_tenant_access"];
const BUSINESS_STEP_KEYS = ["link_session", "create_business", "seed_business"];

interface WaSession { sessionId: string; name: string; status: string; mode: string; linkedToThisTenant: boolean }
interface TenantSummary { id: string; name: string; slug: string; currency: string; timezone: string; status: string }

interface Facility { name: string; sport: string; indoor: boolean; capacity: number }

interface FormState {
    type: BusinessTypeKey | null;
    tenantName: string;
    slug: string; // tenant (database) slug
    name: string; // business name
    businessSlug: string;
    entryCode: string;
    contactName: string;
    phone: string;
    email: string;
    address: string;
    city: string;
    timezone: string;
    currency: string;
    waSessionId: string;
    facilities: Facility[];
    open24x7: boolean;
    openTime: string;
    closeTime: string;
    slotDuration: number;
    bufferMin: number;
    maxAdvanceDays: number;
    holdTimeoutMin: number;
    offPeakPrice: number;
    peakPrice: number;
    peakStart: string;
    peakEnd: string;
    weekendPeak: boolean;
    paymentMethods: string[];
    paymentInstructions: string;
    reminderMin: number;
    welcomeMessage: string;
}

const initialState: FormState = {
    type: null,
    tenantName: "",
    slug: "",
    name: "",
    businessSlug: "",
    entryCode: "",
    contactName: "",
    phone: "",
    email: "",
    address: "",
    city: "",
    timezone: "Asia/Karachi",
    currency: "PKR",
    waSessionId: "",
    facilities: [{ name: "Court 1", sport: "FUTSAL", indoor: true, capacity: 10 }],
    open24x7: true,
    openTime: "08:00",
    closeTime: "02:00",
    slotDuration: 60,
    bufferMin: 0,
    maxAdvanceDays: 14,
    holdTimeoutMin: 15,
    offPeakPrice: 3000,
    peakPrice: 5000,
    peakStart: "17:00",
    peakEnd: "01:00",
    weekendPeak: true,
    paymentMethods: ["CASH", "BANK_TRANSFER"],
    paymentInstructions: "",
    reminderMin: 60,
    welcomeMessage: "Welcome to {business}! Reply *book* to reserve a slot or *my bookings* to see your reservations.",
};

const slugify = (s: string, max = 30) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, max);
const codeify = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
const label = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export default function BusinessWizardPage() {
    return (
        <Suspense fallback={<div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>}>
            <BusinessWizard />
        </Suspense>
    );
}

function BusinessWizard() {
    const tenantId = useSearchParams().get("tenantId");
    const addMode = !!tenantId;
    const [tenant, setTenant] = useState<TenantSummary | null>(null);
    const [sessions, setSessions] = useState<WaSession[]>([]);
    const [sessionsLoaded, setSessionsLoaded] = useState(false);
    const [step, setStep] = useState(0);
    const [form, setForm] = useState<FormState>(initialState);
    const [touched, setTouched] = useState({ slug: false, businessSlug: false, entryCode: false, tenantName: false });
    const [confirmPurge, setConfirmPurge] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [runId, setRunId] = useState<string | null>(null);
    const [createdTenantId, setCreatedTenantId] = useState<string | null>(tenantId);
    const run = useRun(runId, (r) => {
        if (r.status === "OK") toast.success(`${form.name} is set up`);
        else toast.error("Provisioning failed. Check the failed step, then retry.");
    });
    const running = submitting || (!!run && (run.status === "RUNNING" || run.status === "PENDING")) || (!!runId && !run);

    useEffect(() => {
        const qs = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : "";
        fetch(`/api/business/sessions${qs}`).then((r) => r.json()).then((j) => {
            if (j.status) setSessions(j.data);
        }).finally(() => setSessionsLoaded(true));
        if (tenantId) {
            fetch(`/api/business/tenants/${tenantId}`).then((r) => r.json()).then((j) => {
                if (!j.status) return toast.error(j.message);
                setTenant(j.data);
                setForm((f) => ({ ...f, currency: j.data.currency, timezone: j.data.timezone }));
            });
        }
    }, [tenantId]);

    const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

    const setBusinessName = (name: string) => setForm((f) => ({
        ...f,
        name,
        ...(!touched.tenantName && !addMode ? { tenantName: name } : {}),
        ...(!touched.slug && !addMode ? { slug: slugify(name) } : {}),
        ...(!touched.businessSlug ? { businessSlug: slugify(name, 40) } : {}),
        ...(!touched.entryCode ? { entryCode: codeify(name) } : {}),
    }));

    const selectedSession = sessions.find((s) => s.sessionId === form.waSessionId);
    const needsPurge = !!selectedSession && selectedSession.mode !== "BUSINESS";

    const slotsPerDay = useMemo(() => {
        const step = form.slotDuration + form.bufferMin;
        if (step <= 0) return 0;
        let minutes = 24 * 60;
        if (!form.open24x7) {
            const [oh, om] = form.openTime.split(":").map(Number);
            const [ch, cm] = form.closeTime.split(":").map(Number);
            minutes = (ch * 60 + cm - (oh * 60 + om) + 1440) % 1440 || 1440;
        }
        return Math.floor(minutes / step);
    }, [form.slotDuration, form.bufferMin, form.open24x7, form.openTime, form.closeTime]);

    const stepError = (s: number): string | null => {
        if (s === 0 && !form.type) return "Select a business type";
        if (s === 1) {
            if (!form.name.trim()) return "Business name is required";
            if (!/^[a-z][a-z0-9_]{1,39}$/.test(form.businessSlug)) return "Business slug must be 2–40 chars, start with a letter: a–z, 0–9, _";
            if (!/^[A-Z0-9]{3,20}$/.test(form.entryCode)) return "Entry code must be 3–20 capital letters or digits";
            if (!addMode) {
                if (form.tenantName.trim().length < 2) return "Client name is required";
                if (!/^[a-z][a-z0-9_]{2,29}$/.test(form.slug)) return "Database slug must be 3–30 chars, start with a letter: a–z, 0–9, _";
                if (!form.phone.trim()) return "Contact phone is required";
            }
            if (!form.waSessionId) return "Select the WhatsApp number that will run the bot";
        }
        if (s === 2) {
            if (form.facilities.length === 0) return "Add at least one court / ground";
            if (form.facilities.some((f) => !f.name.trim())) return "Every facility needs a name";
            if (form.slotDuration < 15) return "Slot duration must be at least 15 minutes";
            if (form.paymentMethods.length === 0) return "Select at least one payment method";
        }
        return null;
    };

    const next = () => {
        const err = stepError(step);
        if (err) return toast.error(err);
        setStep((s) => Math.min(s + 1, STEPS.length - 1));
    };

    const buildBusiness = () => ({
        type: form.type,
        name: form.name.trim(),
        slug: form.businessSlug,
        entryCode: form.entryCode,
        waSessionId: form.waSessionId,
        phone: form.phone,
        address: form.address,
        city: form.city,
        config: {
            facilities: form.facilities.map((f) => ({ name: f.name.trim(), sport: f.sport, indoor: f.indoor, capacity: f.capacity || undefined })),
            open24x7: form.open24x7,
            openTime: form.openTime,
            closeTime: form.closeTime,
            slotDuration: form.slotDuration,
            bufferMin: form.bufferMin,
            maxAdvanceDays: form.maxAdvanceDays,
            holdTimeoutMin: form.holdTimeoutMin,
            offPeakPrice: form.offPeakPrice,
            peakPrice: form.peakPrice,
            peakStart: form.peakStart,
            peakEnd: form.peakEnd,
            weekendPeak: form.weekendPeak,
            paymentMethods: form.paymentMethods,
            paymentInstructions: form.paymentInstructions,
            reminderMin: form.reminderMin,
            welcomeMessage: form.welcomeMessage,
        },
    });

    const automate = async () => {
        for (const s of [0, 1, 2]) {
            const err = stepError(s);
            if (err) { setStep(s); return toast.error(err); }
        }
        if (!confirmPurge) return toast.error("Tick the confirmation box first");
        setSubmitting(true);
        try {
            const body = addMode
                ? { business: buildBusiness(), confirmPurge: true }
                : {
                    tenant: {
                        name: form.tenantName.trim(), slug: form.slug, timezone: form.timezone, currency: form.currency,
                        contactName: form.contactName, contactPhone: form.phone, contactEmail: form.email,
                    },
                    business: buildBusiness(),
                    confirmPurge: true,
                };
            const res = await fetch(addMode ? `/api/business/tenants/${tenantId}/businesses` : "/api/business/tenants", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            });
            const json = await res.json();
            if (!json.status) return toast.error(json.message);
            if (json.data.tenantId) setCreatedTenantId(json.data.tenantId);
            setRunId(json.data.runId);
        } catch {
            toast.error("Request failed");
        } finally {
            setSubmitting(false);
        }
    };

    const retry = async () => {
        if (!createdTenantId) return;
        setSubmitting(true);
        try {
            const res = await fetch(`/api/business/tenants/${createdTenantId}/retry`, { method: "POST" });
            const json = await res.json();
            if (!json.status) return toast.error(json.message);
            setRunId(json.data.runId);
        } finally {
            setSubmitting(false);
        }
    };

    const updateFacility = (i: number, patch: Partial<Facility>) =>
        set("facilities", form.facilities.map((f, idx) => (idx === i ? { ...f, ...patch } : f)));

    const plannedSteps: RunStep[] = (addMode ? BUSINESS_STEP_KEYS : [...TENANT_STEP_KEYS, ...BUSINESS_STEP_KEYS])
        .map((stepKey) => ({ stepKey, status: "PENDING", message: null }));
    const locked = !!runId; // once started, the form can't change

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
                        <Building2 className="h-6 w-6 text-primary" /> {addMode ? "Add business" : "New tenant"}
                    </h1>
                    <p className="text-sm text-muted-foreground">
                        {addMode
                            ? <>Add a business to <span className="font-medium text-foreground">{tenant?.name ?? "…"}</span>. It uses the tenant&apos;s own database.</>
                            : "Set up a client, its own database and its WhatsApp booking bot in one go."}
                    </p>
                </div>
                <Button variant="outline" size="sm" asChild>
                    <Link href={addMode ? `/dashboard/business/${tenantId}` : "/dashboard/business"}><ChevronLeft className="h-4 w-4 mr-1" /> Back</Link>
                </Button>
            </div>

            {/* Stepper */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {STEPS.map((s, i) => (
                    <div key={s} className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            disabled={i > step || locked}
                            onClick={() => setStep(i)}
                            className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium transition-colors
                                ${i === step ? "bg-primary text-primary-foreground" : i < step ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}
                        >
                            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-background/20">
                                {i < step ? <Check className="h-3 w-3" /> : i + 1}
                            </span>
                            {s}
                        </button>
                        {i < STEPS.length - 1 && <div className="h-px w-6 bg-border" />}
                    </div>
                ))}
            </div>

            {/* Step 1: type */}
            {step === 0 && (
                <div className="grid gap-4 sm:grid-cols-2">
                    {BUSINESS_TYPES.map((bt) => {
                        const Icon = bt.icon;
                        const selected = form.type === bt.key;
                        return (
                            <button
                                key={bt.key}
                                type="button"
                                disabled={!bt.available}
                                onClick={() => set("type", bt.key)}
                                className={`text-left rounded-xl border p-5 transition-all
                                    ${selected ? "border-primary ring-2 ring-primary/30 bg-primary/5" : "hover:border-primary/50"}
                                    ${!bt.available ? "opacity-50 cursor-not-allowed" : ""}`}
                            >
                                <div className="flex items-start justify-between">
                                    <div className="rounded-lg bg-primary/10 p-2.5"><Icon className="h-5 w-5 text-primary" /></div>
                                    {selected && <CircleCheck className="h-5 w-5 text-primary" />}
                                    {!bt.available && <Badge variant="secondary">Coming soon</Badge>}
                                </div>
                                <div className="mt-3 font-semibold">{bt.title}</div>
                                <div className="text-sm text-muted-foreground">{bt.description}</div>
                            </button>
                        );
                    })}
                </div>
            )}

            {/* Step 2: details */}
            {step === 1 && (
                <div className="grid gap-4">
                    {!addMode && (
                        <Card>
                            <CardHeader>
                                <CardTitle>Client (tenant)</CardTitle>
                                <CardDescription>The organisation you are setting this up for. It gets its own database.</CardDescription>
                            </CardHeader>
                            <CardContent className="grid gap-4 sm:grid-cols-2">
                                <Field label="Client name">
                                    <Input value={form.tenantName} placeholder="Goal Group" onChange={(e) => { setTouched((t) => ({ ...t, tenantName: true })); set("tenantName", e.target.value); }} />
                                </Field>
                                <Field label="Database slug" hint={`Database biz_${form.slug || "…"} · user t_${form.slug || "…"} (can't be changed later)`}>
                                    <Input value={form.slug} onChange={(e) => { setTouched((t) => ({ ...t, slug: true })); set("slug", slugify(e.target.value)); }} />
                                </Field>
                                <Field label="Contact name">
                                    <Input value={form.contactName} onChange={(e) => set("contactName", e.target.value)} />
                                </Field>
                                <Field label="Contact phone" hint="Also added as the business owner (staff)">
                                    <Input value={form.phone} placeholder="+92 300 1234567" onChange={(e) => set("phone", e.target.value)} />
                                </Field>
                                <Field label="Email (optional)">
                                    <Input type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
                                </Field>
                                <Field label="Timezone">
                                    <Input value={form.timezone} onChange={(e) => set("timezone", e.target.value)} />
                                </Field>
                                <Field label="Currency">
                                    <Select value={form.currency} onValueChange={(v) => set("currency", v)}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            {["PKR", "USD", "AED", "SAR", "IDR", "BRL", "EUR"].map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </Field>
                            </CardContent>
                        </Card>
                    )}

                    <Card>
                        <CardHeader>
                            <CardTitle>Business</CardTitle>
                            <CardDescription>The venue customers book with.</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-4 sm:grid-cols-2">
                            <Field label="Business name">
                                <Input value={form.name} placeholder="Goal Arena DHA" onChange={(e) => setBusinessName(e.target.value)} />
                            </Field>
                            <Field label="Business slug">
                                <Input value={form.businessSlug} onChange={(e) => { setTouched((t) => ({ ...t, businessSlug: true })); set("businessSlug", slugify(e.target.value, 40)); }} />
                            </Field>
                            <Field label="Entry code" hint={`Share link: wa.me/<number>?text=${form.entryCode || "CODE"}`}>
                                <Input value={form.entryCode} onChange={(e) => { setTouched((t) => ({ ...t, entryCode: true })); set("entryCode", e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20)); }} />
                            </Field>
                            {addMode && (
                                <Field label="Business phone (optional)">
                                    <Input value={form.phone} onChange={(e) => set("phone", e.target.value)} />
                                </Field>
                            )}
                            <Field label="Address">
                                <Input value={form.address} onChange={(e) => set("address", e.target.value)} />
                            </Field>
                            <Field label="City">
                                <Input value={form.city} onChange={(e) => set("city", e.target.value)} />
                            </Field>
                            <Field label="WhatsApp number (runs the booking bot)" className="sm:col-span-2"
                                hint={sessionsLoaded && sessions.length === 0 ? "No sessions available: create a session you own first (it must not belong to another tenant)" : undefined}>
                                <Select value={form.waSessionId} onValueChange={(v) => { set("waSessionId", v); setConfirmPurge(false); }}>
                                    <SelectTrigger><SelectValue placeholder={sessionsLoaded ? "Select a session" : "Loading…"} /></SelectTrigger>
                                    <SelectContent>
                                        {sessions.map((s) => (
                                            <SelectItem key={s.sessionId} value={s.sessionId}>
                                                {s.name} ({s.status.toLowerCase()}){s.linkedToThisTenant ? " · already used by this tenant" : ""}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </Field>
                            {needsPurge && (
                                <div className="sm:col-span-2 flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                                    <TriangleAlert className="h-4 w-4 mt-0.5 shrink-0 text-amber-600" />
                                    <span>
                                        <b>{selectedSession?.name}</b> is a personal session. Linking it switches it to business mode and
                                        <b> permanently deletes</b> its stored chats, contacts, groups, labels, broadcasts and media in WA-AKG.
                                        The WhatsApp login stays connected.
                                    </span>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* Step 3: configuration */}
            {step === 2 && (
                <div className="grid gap-4 lg:grid-cols-2">
                    <Card className="lg:col-span-2">
                        <CardHeader className="flex flex-row items-center justify-between space-y-0">
                            <div>
                                <CardTitle>Courts / grounds</CardTitle>
                                <CardDescription>Each facility gets its own slot calendar.</CardDescription>
                            </div>
                            <Button size="sm" variant="outline" onClick={() => set("facilities", [...form.facilities, { name: `Court ${form.facilities.length + 1}`, sport: "FUTSAL", indoor: true, capacity: 10 }])}>
                                <Plus className="h-4 w-4 mr-1" /> Add
                            </Button>
                        </CardHeader>
                        <CardContent className="space-y-3">
                            {form.facilities.map((f, i) => (
                                <div key={i} className="grid grid-cols-2 gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_160px_110px_100px_auto] sm:items-end">
                                    <Field label="Name"><Input value={f.name} onChange={(e) => updateFacility(i, { name: e.target.value })} /></Field>
                                    <Field label="Sport">
                                        <Select value={f.sport} onValueChange={(v) => updateFacility(i, { sport: v })}>
                                            <SelectTrigger><SelectValue /></SelectTrigger>
                                            <SelectContent>{SPORTS.map((s) => <SelectItem key={s} value={s}>{label(s)}</SelectItem>)}</SelectContent>
                                        </Select>
                                    </Field>
                                    <Field label="Players"><Input type="number" min={1} value={f.capacity} onChange={(e) => updateFacility(i, { capacity: Number(e.target.value) })} /></Field>
                                    <div className="flex items-center gap-2 h-9">
                                        <Switch checked={f.indoor} onCheckedChange={(v) => updateFacility(i, { indoor: v })} />
                                        <span className="text-sm">{f.indoor ? "Indoor" : "Outdoor"}</span>
                                    </div>
                                    <Button variant="ghost" size="icon" aria-label="Remove facility" onClick={() => set("facilities", form.facilities.filter((_, idx) => idx !== i))}>
                                        <Trash2 className="h-4 w-4 text-destructive" />
                                    </Button>
                                </div>
                            ))}
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle>Hours & slots</CardTitle>
                            <CardDescription>{slotsPerDay} slots/day per facility</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-4 sm:grid-cols-2">
                            <div className="flex items-center justify-between rounded-lg border p-3 sm:col-span-2">
                                <div>
                                    <div className="text-sm font-medium">Open 24/7</div>
                                    <div className="text-xs text-muted-foreground">Turn off to set daily open/close times</div>
                                </div>
                                <Switch checked={form.open24x7} onCheckedChange={(v) => set("open24x7", v)} />
                            </div>
                            {!form.open24x7 && (
                                <>
                                    <Field label="Opens"><Input type="time" value={form.openTime} onChange={(e) => set("openTime", e.target.value)} /></Field>
                                    <Field label="Closes"><Input type="time" value={form.closeTime} onChange={(e) => set("closeTime", e.target.value)} /></Field>
                                </>
                            )}
                            <Field label="Slot duration">
                                <Select value={String(form.slotDuration)} onValueChange={(v) => set("slotDuration", Number(v))}>
                                    <SelectTrigger><SelectValue /></SelectTrigger>
                                    <SelectContent>{[30, 60, 90, 120].map((m) => <SelectItem key={m} value={String(m)}>{m} min</SelectItem>)}</SelectContent>
                                </Select>
                            </Field>
                            <Field label="Buffer between slots (min)"><Input type="number" min={0} value={form.bufferMin} onChange={(e) => set("bufferMin", Number(e.target.value))} /></Field>
                            <Field label="Bookable days ahead"><Input type="number" min={1} max={90} value={form.maxAdvanceDays} onChange={(e) => set("maxAdvanceDays", Number(e.target.value))} /></Field>
                            <Field label="Hold unpaid booking (min)"><Input type="number" min={5} value={form.holdTimeoutMin} onChange={(e) => set("holdTimeoutMin", Number(e.target.value))} /></Field>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle>Pricing</CardTitle>
                            <CardDescription>Per slot, in {form.currency}.</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-4 sm:grid-cols-2">
                            <Field label="Off-peak price"><Input type="number" min={0} value={form.offPeakPrice} onChange={(e) => set("offPeakPrice", Number(e.target.value))} /></Field>
                            <Field label="Peak price"><Input type="number" min={0} value={form.peakPrice} onChange={(e) => set("peakPrice", Number(e.target.value))} /></Field>
                            <Field label="Peak starts"><Input type="time" value={form.peakStart} onChange={(e) => set("peakStart", e.target.value)} /></Field>
                            <Field label="Peak ends"><Input type="time" value={form.peakEnd} onChange={(e) => set("peakEnd", e.target.value)} /></Field>
                            <div className="flex items-center justify-between rounded-lg border p-3 sm:col-span-2">
                                <span className="text-sm">Weekends are peak all day</span>
                                <Switch checked={form.weekendPeak} onCheckedChange={(v) => set("weekendPeak", v)} />
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="lg:col-span-2">
                        <CardHeader>
                            <CardTitle>Payments & bot</CardTitle>
                            <CardDescription>How customers pay and what the bot says first.</CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="flex flex-wrap gap-2">
                                {PAYMENT_METHODS.map((m) => {
                                    const on = form.paymentMethods.includes(m);
                                    return (
                                        <button key={m} type="button"
                                            onClick={() => set("paymentMethods", on ? form.paymentMethods.filter((x) => x !== m) : [...form.paymentMethods, m])}
                                            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${on ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}>
                                            {label(m)}
                                        </button>
                                    );
                                })}
                            </div>
                            <div className="grid gap-4 sm:grid-cols-[200px_1fr]">
                                <Field label="Reminder before start (min)"><Input type="number" min={0} value={form.reminderMin} onChange={(e) => set("reminderMin", Number(e.target.value))} /></Field>
                                <Field label="Welcome message"><Textarea rows={3} value={form.welcomeMessage} onChange={(e) => set("welcomeMessage", e.target.value)} /></Field>
                            </div>
                            <Field label="Payment instructions (sent with each booking)">
                                <Textarea rows={3} value={form.paymentInstructions} placeholder={"Bank: Meezan Bank\nTitle: Goal Arena\nAccount: 0123-4567890"} onChange={(e) => set("paymentInstructions", e.target.value)} />
                            </Field>
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* Step 4: review */}
            {step === 3 && (
                <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
                    <Card>
                        <CardHeader>
                            <CardTitle>Review</CardTitle>
                            <CardDescription>Everything below is created when you click Automate.</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                            <Row k="Type" v={BUSINESS_TYPES.find((b) => b.key === form.type)?.title} />
                            {addMode
                                ? <Row k="Tenant" v={tenant ? `${tenant.name} (biz_${tenant.slug})` : undefined} />
                                : <>
                                    <Row k="Client" v={form.tenantName} />
                                    <Row k="Database / user" v={`biz_${form.slug} / t_${form.slug}`} />
                                    <Row k="Contact" v={[form.contactName, form.phone, form.email].filter(Boolean).join(" · ")} />
                                </>}
                            <Row k="Business" v={`${form.name} (${form.businessSlug})`} />
                            <Row k="Entry code" v={form.entryCode} />
                            <Row k="WhatsApp number" v={selectedSession ? `${selectedSession.name}${needsPurge ? " (switches to business mode)" : ""}` : form.waSessionId} />
                            <Row k="Facilities" v={form.facilities.map((f) => `${f.name} (${label(f.sport)})`).join(", ")} />
                            <Row k="Hours" v={form.open24x7 ? "24/7" : `${form.openTime}–${form.closeTime}`} />
                            <Row k="Slots" v={`${form.slotDuration} min · ${slotsPerDay}/day · ${form.maxAdvanceDays} days ahead`} />
                            <Row k="Pricing" v={`${form.currency} ${form.offPeakPrice} off-peak · ${form.peakPrice} peak (${form.peakStart}–${form.peakEnd})${form.weekendPeak ? " · weekends peak" : ""}`} />
                            <Row k="Payments" v={form.paymentMethods.map(label).join(", ")} />
                            <Row k="Reminder" v={`${form.reminderMin} min before`} />
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle>Provisioning</CardTitle>
                            <CardDescription>
                                {!run ? "These steps run on the server." : run.status === "OK" ? "Done." : run.status === "FAILED" ? "A step failed." : "Running… you can leave this page; it keeps going."}
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <StepList steps={run?.steps ?? plannedSteps} />

                            {!runId && (
                                <label className="flex gap-2 text-sm cursor-pointer">
                                    <Checkbox className="mt-0.5" checked={confirmPurge} onCheckedChange={(v) => setConfirmPurge(v === true)} />
                                    <span>
                                        {needsPurge
                                            ? <>I understand <b>{selectedSession?.name}</b>&apos;s stored chats, contacts and media will be deleted and it will run in business mode.</>
                                            : <>I have reviewed the setup.</>}
                                    </span>
                                </label>
                            )}

                            {!runId && (
                                <Button className="w-full" disabled={running || !confirmPurge} onClick={automate}>
                                    {running ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Rocket className="h-4 w-4 mr-2" />}
                                    Automate
                                </Button>
                            )}
                            {run?.status === "FAILED" && (
                                <Button className="w-full" variant="outline" disabled={running} onClick={retry}>
                                    <RotateCcw className="h-4 w-4 mr-2" /> Retry
                                </Button>
                            )}
                            {run && createdTenantId && run.status !== "RUNNING" && (
                                <Button className="w-full" variant={run.status === "OK" ? "default" : "ghost"} asChild>
                                    <Link href={`/dashboard/business/${createdTenantId}`}>Open tenant</Link>
                                </Button>
                            )}
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* Nav */}
            {!locked && (
                <div className="flex justify-between">
                    <Button variant="outline" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
                        <ChevronLeft className="h-4 w-4 mr-1" /> Back
                    </Button>
                    {step < STEPS.length - 1 && (
                        <Button onClick={next}>Next <ChevronRight className="h-4 w-4 ml-1" /></Button>
                    )}
                </div>
            )}
        </div>
    );
}

function Field({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: React.ReactNode }) {
    return (
        <div className={`space-y-1.5 ${className ?? ""}`}>
            <Label className="text-xs">{label}</Label>
            {children}
            {hint && <p className="text-[11px] text-muted-foreground font-mono">{hint}</p>}
        </div>
    );
}

function Row({ k, v }: { k: string; v?: string }) {
    return (
        <div className="flex flex-col">
            <span className="text-xs text-muted-foreground">{k}</span>
            <span className="font-medium break-words">{v || "—"}</span>
        </div>
    );
}
