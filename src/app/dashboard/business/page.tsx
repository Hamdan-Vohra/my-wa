"use client";

// Business Automation — UI prototype.
// Backend (tenant DB provisioning) is pending schema review; see docs/BUSINESS_AUTOMATION_PLAN.md.
// Strings are English-only until the flow is approved, then they move to next-intl.

import { useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSession } from "@/components/dashboard/session-provider";
import { toast } from "sonner";
import {
    Building2, Trophy, Scissors, Stethoscope, UtensilsCrossed, Check, ChevronLeft, ChevronRight,
    Plus, Trash2, Rocket, Loader2, CircleCheck, Circle, Clock, Info,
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

const PROVISION_STEPS = [
    "Create tenant record",
    "Create tenant schema",
    "Apply tenant migrations",
    "Seed profile, facilities & pricing",
    "Generate 24/7 slots",
    "Link WhatsApp session & enable bot",
];

interface Facility { name: string; sport: string; indoor: boolean; capacity: number }

interface FormState {
    type: BusinessTypeKey | null;
    name: string;
    slug: string;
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
    reminderMin: number;
    welcomeMessage: string;
}

const initialState: FormState = {
    type: null,
    name: "",
    slug: "",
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
    reminderMin: 60,
    welcomeMessage: "Welcome to {business}! Reply *book* to reserve a slot or *my bookings* to see your reservations.",
};

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 30);
const label = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export default function BusinessAutomationPage() {
    const { sessions } = useSession();
    const [step, setStep] = useState(0);
    const [form, setForm] = useState<FormState>(initialState);
    const [slugTouched, setSlugTouched] = useState(false);
    const [running, setRunning] = useState(false);
    const [progress, setProgress] = useState(-1);

    const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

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

    const totalSlots = slotsPerDay * form.facilities.length * form.maxAdvanceDays;

    const stepError = (s: number): string | null => {
        if (s === 0 && !form.type) return "Select a business type";
        if (s === 1) {
            if (!form.name.trim()) return "Business name is required";
            if (!/^[a-z][a-z0-9_]{2,29}$/.test(form.slug)) return "Slug must be 3–30 chars, start with a letter: a–z, 0–9, _";
            if (!form.phone.trim()) return "Contact phone is required";
            if (!form.waSessionId) return "Select the WhatsApp session that will run the bot";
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

    const automate = async () => {
        setRunning(true);
        // Simulated until POST /api/business/tenants exists.
        for (let i = 0; i < PROVISION_STEPS.length; i++) {
            setProgress(i);
            await new Promise((r) => setTimeout(r, 600));
        }
        setProgress(PROVISION_STEPS.length);
        setRunning(false);
        toast.success(`${form.name} configured (preview — backend not connected yet)`);
    };

    const reset = () => {
        setForm(initialState);
        setSlugTouched(false);
        setStep(0);
        setProgress(-1);
    };

    const updateFacility = (i: number, patch: Partial<Facility>) =>
        set("facilities", form.facilities.map((f, idx) => (idx === i ? { ...f, ...patch } : f)));

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
                        <Building2 className="h-6 w-6 text-primary" /> Business Automation
                    </h1>
                    <p className="text-sm text-muted-foreground">
                        Set up a business, its own database and its WhatsApp booking bot in one go.
                    </p>
                </div>
                <Badge variant="outline" className="w-fit gap-1"><Info className="h-3 w-3" /> Preview</Badge>
            </div>

            {/* Stepper */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {STEPS.map((s, i) => (
                    <div key={s} className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            disabled={i > step || running}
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
                <Card>
                    <CardHeader>
                        <CardTitle>Business details</CardTitle>
                        <CardDescription>Stored in the tenant record and the business profile.</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-4 sm:grid-cols-2">
                        <Field label="Business name">
                            <Input value={form.name} placeholder="Goal Arena" onChange={(e) => {
                                set("name", e.target.value);
                                if (!slugTouched) set("slug", slugify(e.target.value));
                            }} />
                        </Field>
                        <Field label="Slug" hint={`Database: biz_${form.slug || "…"}`}>
                            <Input value={form.slug} onChange={(e) => { setSlugTouched(true); set("slug", slugify(e.target.value)); }} />
                        </Field>
                        <Field label="Contact phone">
                            <Input value={form.phone} placeholder="+92 300 1234567" onChange={(e) => set("phone", e.target.value)} />
                        </Field>
                        <Field label="Email (optional)">
                            <Input type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
                        </Field>
                        <Field label="Address">
                            <Input value={form.address} onChange={(e) => set("address", e.target.value)} />
                        </Field>
                        <Field label="City">
                            <Input value={form.city} onChange={(e) => set("city", e.target.value)} />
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
                        <Field label="WhatsApp session (runs the booking bot)" className="sm:col-span-2">
                            <Select value={form.waSessionId} onValueChange={(v) => set("waSessionId", v)}>
                                <SelectTrigger><SelectValue placeholder={sessions.length ? "Select a session" : "No sessions — create one first"} /></SelectTrigger>
                                <SelectContent>
                                    {sessions.map((s) => (
                                        <SelectItem key={s.sessionId} value={s.sessionId}>
                                            {s.name} ({s.status})
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                    </CardContent>
                </Card>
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
                            <CardDescription>{slotsPerDay} slots/day per facility · {totalSlots.toLocaleString()} slots generated up front</CardDescription>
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
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* Step 4: review */}
            {step === 3 && (
                <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
                    <Card>
                        <CardHeader>
                            <CardTitle>Review</CardTitle>
                            <CardDescription>Everything below is created when you click Automate.</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                            <Row k="Type" v={BUSINESS_TYPES.find((b) => b.key === form.type)?.title} />
                            <Row k="Business" v={form.name} />
                            <Row k="Database" v={`biz_${form.slug}`} />
                            <Row k="WhatsApp session" v={sessions.find((s) => s.sessionId === form.waSessionId)?.name ?? form.waSessionId} />
                            <Row k="Facilities" v={form.facilities.map((f) => `${f.name} (${label(f.sport)})`).join(", ")} />
                            <Row k="Hours" v={form.open24x7 ? "24/7" : `${form.openTime}–${form.closeTime}`} />
                            <Row k="Slots" v={`${form.slotDuration} min · ${slotsPerDay}/day · ${form.maxAdvanceDays} days ahead`} />
                            <Row k="Pricing" v={`${form.currency} ${form.offPeakPrice} off-peak · ${form.peakPrice} peak (${form.peakStart}–${form.peakEnd})`} />
                            <Row k="Payments" v={form.paymentMethods.map(label).join(", ")} />
                            <Row k="Reminder" v={`${form.reminderMin} min before`} />
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle>Provisioning</CardTitle>
                            <CardDescription>Simulated until the backend is built.</CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-3">
                            {PROVISION_STEPS.map((s, i) => (
                                <div key={s} className="flex items-center gap-2 text-sm">
                                    {progress > i ? <CircleCheck className="h-4 w-4 text-green-600" />
                                        : progress === i ? <Loader2 className="h-4 w-4 animate-spin text-primary" />
                                            : progress === -1 ? <Circle className="h-4 w-4 text-muted-foreground" />
                                                : <Clock className="h-4 w-4 text-muted-foreground" />}
                                    <span className={progress > i ? "" : "text-muted-foreground"}>{s}</span>
                                </div>
                            ))}
                            {progress >= PROVISION_STEPS.length ? (
                                <Button className="w-full" variant="outline" onClick={reset}>Set up another business</Button>
                            ) : (
                                <Button className="w-full" disabled={running} onClick={automate}>
                                    {running ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Rocket className="h-4 w-4 mr-2" />}
                                    Automate
                                </Button>
                            )}
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* Nav */}
            <div className="flex justify-between">
                <Button variant="outline" disabled={step === 0 || running} onClick={() => setStep((s) => s - 1)}>
                    <ChevronLeft className="h-4 w-4 mr-1" /> Back
                </Button>
                {step < STEPS.length - 1 && (
                    <Button onClick={next}>Next <ChevronRight className="h-4 w-4 ml-1" /></Button>
                )}
            </div>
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
