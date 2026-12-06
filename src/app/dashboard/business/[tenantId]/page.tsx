"use client";

// Business Automation: tenant detail. English-only strings until the flow is approved (then next-intl).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
    AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
    AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { StatusBadge } from "@/components/business/status-badge";
import { StepList, type Run } from "@/components/business/run-progress";
import { RUN_KIND_LABELS } from "@/modules/business/steps";
import { toast } from "sonner";
import {
    Building2, ChevronLeft, Loader2, Plus, Pause, Play, RotateCcw, Trash2, Smartphone, Store, History, ChevronDown, Pencil, Unlink,
} from "lucide-react";

interface TenantDetail {
    id: string;
    slug: string;
    name: string;
    status: string;
    dbName: string;
    dbUser: string;
    schemaVersion: number;
    timezone: string;
    currency: string;
    contactName: string | null;
    contactPhone: string | null;
    contactEmail: string | null;
    notes: string | null;
    lastError: string | null;
    createdAt: string;
    inProgress: boolean;
    sessions: { id: string; waSessionId: string; label: string | null; wa: { name: string; status: string; mode: string } | null }[];
    businesses: { id: string; name: string; slug: string; entryCode: string; businessType: string; status: string; tenantSession: { waSessionId: string } }[];
    runs: Run[];
}

type Loaded = { data?: TenantDetail; error?: string; notFound?: boolean };

async function fetchTenant(tenantId: string): Promise<Loaded> {
    try {
        const res = await fetch(`/api/business/tenants/${tenantId}`, { cache: "no-store" });
        if (res.status === 404) return { notFound: true };
        const json = await res.json();
        return json.status ? { data: json.data } : { error: json.message };
    } catch {
        return { error: "Failed to load tenant" };
    }
}

const fmt = (d: string | null) => (d ? new Date(d).toLocaleString() : "—");

export default function TenantDetailPage() {
    const { tenantId } = useParams<{ tenantId: string }>();
    const router = useRouter();
    const [tenant, setTenant] = useState<TenantDetail | null>(null);
    const [notFound, setNotFound] = useState(false);
    const [busy, setBusy] = useState(false);
    const [openRun, setOpenRun] = useState<string | null>(null);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [confirmSlug, setConfirmSlug] = useState("");
    const [releaseSessions, setReleaseSessions] = useState(true);
    const [editOpen, setEditOpen] = useState(false);
    const [edit, setEdit] = useState({ name: "", contactName: "", contactPhone: "", contactEmail: "", notes: "", syncOwner: true });
    const [unlinkTarget, setUnlinkTarget] = useState<{ waSessionId: string; name: string } | null>(null);
    const [unlinkRelease, setUnlinkRelease] = useState(true);

    const apply = useCallback((r: Loaded) => {
        if (r.notFound) setNotFound(true);
        else if (r.error) toast.error(r.error);
        else if (r.data) setTenant(r.data);
    }, []);
    const load = useCallback(() => fetchTenant(tenantId).then(apply), [tenantId, apply]);

    useEffect(() => {
        let cancelled = false;
        fetchTenant(tenantId).then((r) => { if (!cancelled) apply(r); });
        return () => { cancelled = true; };
    }, [tenantId, apply]);

    const active = !!tenant && (tenant.inProgress || tenant.status === "PROVISIONING" || tenant.runs[0]?.status === "RUNNING");
    useEffect(() => {
        if (!active) return;
        const id = setInterval(load, 1500);
        return () => clearInterval(id);
    }, [active, load]);

    const call = async (url: string, init: RequestInit, success: string) => {
        setBusy(true);
        try {
            const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init });
            const json = await res.json();
            if (!json.status) { toast.error(json.message); return null; }
            toast.success(success);
            return json.data;
        } catch {
            toast.error("Request failed");
            return null;
        } finally {
            setBusy(false);
        }
    };

    const setStatus = async (status: "ACTIVE" | "PAUSED") => {
        if (await call(`/api/business/tenants/${tenantId}`, { method: "PATCH", body: JSON.stringify({ status }) }, status === "PAUSED" ? "Tenant paused" : "Tenant resumed")) load();
    };
    const retry = async () => {
        const data = await call(`/api/business/tenants/${tenantId}/retry`, { method: "POST" }, "Retry started");
        if (data) { setOpenRun(data.runId); load(); }
    };
    const openEdit = () => {
        if (!tenant) return;
        setEdit({
            name: tenant.name, contactName: tenant.contactName ?? "", contactPhone: tenant.contactPhone ? `+${tenant.contactPhone.replace(/^\+/, "")}` : "",
            contactEmail: tenant.contactEmail ?? "", notes: tenant.notes ?? "", syncOwner: true,
        });
        setEditOpen(true);
    };
    const saveEdit = async () => {
        const data = await call(`/api/business/tenants/${tenantId}`, { method: "PATCH", body: JSON.stringify(edit) }, "Client updated");
        if (!data) return;
        const o = data.owner as { updated: number; added: number };
        if (o.updated || o.added) toast.info(`Owner in staff lists: ${o.updated} updated${o.added ? `, ${o.added} added` : ""}`);
        setEditOpen(false);
        load();
    };
    const unlink = async () => {
        if (!unlinkTarget) return;
        const ok = await call(`/api/business/tenants/${tenantId}/sessions/${unlinkTarget.waSessionId}`, { method: "DELETE", body: JSON.stringify({ release: unlinkRelease }) }, "WhatsApp number unlinked");
        if (ok) { setUnlinkTarget(null); load(); }
    };
    const remove = async () => {
        const data = await call(`/api/business/tenants/${tenantId}`, { method: "DELETE", body: JSON.stringify({ confirmSlug, releaseSessions }) }, "Tenant deleted");
        if (data) router.push("/dashboard/business");
    };

    if (notFound) {
        return (
            <div className="space-y-4">
                <p className="text-muted-foreground">Tenant not found.</p>
                <Button variant="outline" asChild><Link href="/dashboard/business"><ChevronLeft className="h-4 w-4 mr-1" /> All tenants</Link></Button>
            </div>
        );
    }
    if (!tenant) return <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

    const lastRun = tenant.runs[0];
    const canRetry = !active && (tenant.status === "FAILED" || lastRun?.status === "FAILED");
    const sessionName = (waSessionId: string) => tenant.sessions.find((s) => s.waSessionId === waSessionId)?.wa?.name ?? waSessionId;

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div>
                    <Link href="/dashboard/business" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 mb-1">
                        <ChevronLeft className="h-3 w-3" /> All tenants
                    </Link>
                    <h1 className="text-2xl font-bold tracking-tight flex flex-wrap items-center gap-2">
                        <Building2 className="h-6 w-6 text-primary" /> {tenant.name} <StatusBadge status={tenant.status} />
                    </h1>
                    <p className="text-sm text-muted-foreground font-mono">{tenant.dbName} · user {tenant.dbUser} · schema v{tenant.schemaVersion}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {canRetry && <Button variant="outline" disabled={busy} onClick={retry}><RotateCcw className="h-4 w-4 mr-1" /> Retry</Button>}
                    {tenant.status === "ACTIVE" && <Button variant="outline" disabled={busy} onClick={() => setStatus("PAUSED")}><Pause className="h-4 w-4 mr-1" /> Pause</Button>}
                    {tenant.status === "PAUSED" && <Button variant="outline" disabled={busy} onClick={() => setStatus("ACTIVE")}><Play className="h-4 w-4 mr-1" /> Resume</Button>}
                    {tenant.status === "ACTIVE" && !active && (
                        <Button asChild><Link href={`/dashboard/business/new?tenantId=${tenant.id}`}><Plus className="h-4 w-4 mr-1" /> Add business</Link></Button>
                    )}
                    <Button variant="outline" className="text-destructive" disabled={busy || active} onClick={() => { setConfirmSlug(""); setDeleteOpen(true); }}>
                        <Trash2 className="h-4 w-4 mr-1" /> Delete
                    </Button>
                </div>
            </div>

            {tenant.status === "FAILED" && tenant.lastError && (
                <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive break-words">
                    <b>Provisioning failed:</b> {tenant.lastError}
                </div>
            )}
            {tenant.status === "PAUSED" && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">Paused: the booking bot will not answer this tenant&apos;s customers.</div>
            )}

            <div className="grid gap-4 lg:grid-cols-3">
                <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0">
                        <CardTitle className="text-base">Details</CardTitle>
                        {(tenant.status === "ACTIVE" || tenant.status === "PAUSED") && (
                            <Button size="sm" variant="outline" disabled={busy} onClick={openEdit}><Pencil className="h-3.5 w-3.5 mr-1" /> Edit</Button>
                        )}
                    </CardHeader>
                    <CardContent className="grid gap-3 text-sm">
                        <Info k="Slug" v={tenant.slug} mono />
                        <Info k="Owner / contact" v={[tenant.contactName, tenant.contactPhone && `+${tenant.contactPhone.replace(/^\+/, "")}`, tenant.contactEmail].filter(Boolean).join(" · ")} />
                        {tenant.notes && <Info k="Notes" v={tenant.notes} />}
                        <Info k="Timezone / currency" v={`${tenant.timezone} · ${tenant.currency}`} />
                        <Info k="Created" v={fmt(tenant.createdAt)} />
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle className="text-base flex items-center gap-2"><Smartphone className="h-4 w-4" /> WhatsApp numbers</CardTitle>
                        <CardDescription>Business mode: no chats or contacts are stored in WA-AKG.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2">
                        {tenant.sessions.length === 0 && <p className="text-sm text-muted-foreground">None linked yet.</p>}
                        {tenant.sessions.some((s) => s.wa && s.wa.status !== "CONNECTED") && (
                            <p className="text-xs text-muted-foreground">Not connected: open Sessions and scan the QR with the bot phone (WhatsApp → Linked devices).</p>
                        )}
                        {tenant.sessions.map((s) => (
                            <div key={s.id} className="flex items-center justify-between gap-2 rounded-lg border p-2.5 text-sm">
                                <div className="min-w-0">
                                    <div className="font-medium truncate">{s.wa?.name ?? s.label ?? s.waSessionId}</div>
                                    <div className="text-xs text-muted-foreground font-mono truncate">{s.waSessionId}</div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    {s.wa ? (
                                        <div className="flex flex-col items-end gap-1">
                                            <StatusBadge status={s.wa.status === "CONNECTED" ? "ACTIVE" : s.wa.status} />
                                            <span className="text-[11px] text-muted-foreground">{s.wa.mode.toLowerCase()}</span>
                                        </div>
                                    ) : <span className="text-xs text-destructive">session deleted</span>}
                                    {!tenant.businesses.some((b) => b.tenantSession.waSessionId === s.waSessionId) && (
                                        <Button variant="ghost" size="icon" aria-label="Unlink number" title="No business uses this number: unlink it" disabled={busy}
                                            onClick={() => { setUnlinkRelease(true); setUnlinkTarget({ waSessionId: s.waSessionId, name: s.wa?.name ?? s.label ?? s.waSessionId }); }}>
                                            <Unlink className="h-4 w-4" />
                                        </Button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle className="text-base flex items-center gap-2"><Store className="h-4 w-4" /> Businesses</CardTitle>
                        <CardDescription>Customers start with the entry code: wa.me/&lt;number&gt;?text=CODE</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2">
                        {tenant.businesses.length === 0 && <p className="text-sm text-muted-foreground">No businesses yet.</p>}
                        {tenant.businesses.map((b) => (
                            <div key={b.id} className="rounded-lg border p-2.5 text-sm">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-medium truncate">{b.name}</span>
                                    <div className="flex items-center gap-1 shrink-0">
                                        <StatusBadge status={b.status} />
                                        {(tenant.status === "ACTIVE" || tenant.status === "PAUSED") && (
                                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Edit ${b.name}`} asChild>
                                                <Link href={`/dashboard/business/${tenant.id}/b/${b.id}`}><Pencil className="h-3.5 w-3.5" /></Link>
                                            </Button>
                                        )}
                                    </div>
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">
                                    code <span className="font-mono text-foreground">{b.entryCode}</span> · {sessionName(b.tenantSession.waSessionId)}
                                </div>
                            </div>
                        ))}
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2"><History className="h-4 w-4" /> Setup runs</CardTitle>
                    <CardDescription>Last 10. Every step is safe to repeat, so Retry runs the failed run again from the start.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                    {tenant.runs.length === 0 && <p className="text-sm text-muted-foreground">No runs.</p>}
                    {tenant.runs.map((r, i) => {
                        const open = openRun === r.id || (openRun === null && i === 0);
                        return (
                            <div key={r.id} className="rounded-lg border">
                                <button type="button" className="flex w-full items-center gap-3 p-3 text-left text-sm" onClick={() => setOpenRun(open ? "" : r.id)}>
                                    <StatusBadge status={r.status} />
                                    <span className="font-medium">{RUN_KIND_LABELS[r.kind] ?? r.kind}</span>
                                    <span className="text-xs text-muted-foreground">{fmt(r.startedAt)}</span>
                                    <ChevronDown className={`ml-auto h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
                                </button>
                                {open && <div className="border-t p-3"><StepList steps={r.steps} /></div>}
                            </div>
                        );
                    })}
                </CardContent>
            </Card>

            <Dialog open={editOpen} onOpenChange={setEditOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Edit client</DialogTitle>
                        <DialogDescription>The database slug, time zone and currency can&apos;t be changed after setup.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-3">
                        <EditField label="Client name (venue or company)">
                            <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                        </EditField>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <EditField label="Owner / contact name">
                                <Input value={edit.contactName} onChange={(e) => setEdit({ ...edit, contactName: e.target.value })} />
                            </EditField>
                            <EditField label="Owner WhatsApp phone" hint="With country code, e.g. +923001234567">
                                <Input value={edit.contactPhone} placeholder="+923001234567" onChange={(e) => setEdit({ ...edit, contactPhone: e.target.value })} />
                            </EditField>
                        </div>
                        <EditField label="Email (optional)">
                            <Input type="email" value={edit.contactEmail} onChange={(e) => setEdit({ ...edit, contactEmail: e.target.value })} />
                        </EditField>
                        <EditField label="Notes (only visible here)">
                            <Textarea rows={2} value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
                        </EditField>
                        <label className="flex gap-2 text-sm cursor-pointer">
                            <Checkbox className="mt-0.5" checked={edit.syncOwner} onCheckedChange={(v) => setEdit({ ...edit, syncOwner: v === true })} />
                            <span>Also update the owner in every business&apos;s staff list (booking alerts and OK / NO commands go to this phone)</span>
                        </label>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" disabled={busy} onClick={() => setEditOpen(false)}>Cancel</Button>
                        <Button disabled={busy || edit.name.trim().length < 2} onClick={saveEdit}>
                            {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Save
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <AlertDialog open={!!unlinkTarget} onOpenChange={(o) => { if (!o) setUnlinkTarget(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Unlink {unlinkTarget?.name}?</AlertDialogTitle>
                        <AlertDialogDescription>No business uses this number any more. Unlinking frees it for another client or personal use.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <label className="flex gap-2 text-sm cursor-pointer">
                        <Checkbox className="mt-0.5" checked={unlinkRelease} onCheckedChange={(v) => setUnlinkRelease(v === true)} />
                        <span>Switch it back to personal mode (it starts storing chats in WA-AKG again)</span>
                    </label>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                        <Button disabled={busy} onClick={unlink}>{busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Unlink</Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Delete {tenant.name}?</AlertDialogTitle>
                        <AlertDialogDescription>
                            This permanently drops the database <b className="font-mono">{tenant.dbName}</b> with all its bookings, customers and chats,
                            and removes the MySQL user <b className="font-mono">{tenant.dbUser}</b>. It cannot be undone.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <div className="space-y-3">
                        <div className="space-y-1.5">
                            <label className="text-xs">Type <b className="font-mono">{tenant.slug}</b> to confirm</label>
                            <Input value={confirmSlug} onChange={(e) => setConfirmSlug(e.target.value)} autoComplete="off" />
                        </div>
                        {tenant.sessions.length > 0 && (
                            <label className="flex gap-2 text-sm cursor-pointer">
                                <Checkbox className="mt-0.5" checked={releaseSessions} onCheckedChange={(v) => setReleaseSessions(v === true)} />
                                <span>Switch its WhatsApp numbers back to personal mode (they start storing chats again)</span>
                            </label>
                        )}
                    </div>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                        <Button variant="destructive" disabled={busy || confirmSlug !== tenant.slug} onClick={remove}>
                            {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Delete permanently
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}

function EditField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
    return (
        <div className="space-y-1.5">
            <Label className="text-xs">{label}</Label>
            {children}
            {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
        </div>
    );
}

function Info({ k, v, mono }: { k: string; v?: string; mono?: boolean }) {
    return (
        <div className="flex flex-col">
            <span className="text-xs text-muted-foreground">{k}</span>
            <span className={`font-medium break-words ${mono ? "font-mono" : ""}`}>{v || "—"}</span>
        </div>
    );
}
