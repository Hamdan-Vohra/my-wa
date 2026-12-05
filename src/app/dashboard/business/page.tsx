"use client";

// Business Automation: tenant list. English-only strings until the flow is approved (then next-intl).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/business/status-badge";
import { Building2, Plus, Loader2, Database, Smartphone, Store, ChevronRight, RefreshCw } from "lucide-react";

interface TenantRow {
    id: string;
    slug: string;
    name: string;
    status: string;
    dbName: string;
    contactName: string | null;
    contactPhone: string | null;
    lastError: string | null;
    createdAt: string;
    _count: { sessions: number; businesses: number };
    lastRun: { status: string; kind: string; startedAt: string } | null;
}

async function fetchTenants(): Promise<{ data?: TenantRow[]; error?: string }> {
    try {
        const res = await fetch("/api/business/tenants", { cache: "no-store" });
        const json = await res.json();
        return json.status ? { data: json.data } : { error: json.message };
    } catch {
        return { error: "Failed to load tenants" };
    }
}

export default function BusinessAutomationPage() {
    const [tenants, setTenants] = useState<TenantRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    const apply = useCallback((r: { data?: TenantRow[]; error?: string }) => {
        setTenants(r.data ?? []);
        setError(r.error ?? null);
    }, []);
    const load = useCallback(() => fetchTenants().then(apply), [apply]);

    useEffect(() => {
        let cancelled = false;
        fetchTenants().then((r) => { if (!cancelled) apply(r); });
        return () => { cancelled = true; };
    }, [apply]);

    // Refresh while something is provisioning
    useEffect(() => {
        if (!tenants?.some((t) => t.status === "PROVISIONING")) return;
        const id = setInterval(load, 3000);
        return () => clearInterval(id);
    }, [tenants, load]);

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
                        <Building2 className="h-6 w-6 text-primary" /> Business Automation
                    </h1>
                    <p className="text-sm text-muted-foreground">
                        Clients (tenants), each with its own database, WhatsApp numbers and businesses.
                    </p>
                </div>
                <div className="flex gap-2">
                    <Button variant="outline" size="icon" aria-label="Refresh" onClick={load}><RefreshCw className="h-4 w-4" /></Button>
                    <Button asChild>
                        <Link href="/dashboard/business/new"><Plus className="h-4 w-4 mr-1" /> New tenant</Link>
                    </Button>
                </div>
            </div>

            {error && <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}

            {tenants === null ? (
                <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : tenants.length === 0 && !error ? (
                <Card>
                    <CardContent className="flex flex-col items-center gap-3 py-16 text-center">
                        <div className="rounded-full bg-primary/10 p-3"><Building2 className="h-6 w-6 text-primary" /></div>
                        <div className="font-semibold">No tenants yet</div>
                        <p className="max-w-sm text-sm text-muted-foreground">
                            Create a tenant to give a client their own database and a WhatsApp booking bot.
                        </p>
                        <Button asChild><Link href="/dashboard/business/new"><Plus className="h-4 w-4 mr-1" /> New tenant</Link></Button>
                    </CardContent>
                </Card>
            ) : (
                <div className="grid gap-3">
                    {tenants.map((t) => (
                        <Link key={t.id} href={`/dashboard/business/${t.id}`} className="group">
                            <Card className="transition-colors group-hover:border-primary/50">
                                <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-semibold">{t.name}</span>
                                            <StatusBadge status={t.status} />
                                        </div>
                                        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                            <span className="flex items-center gap-1 font-mono"><Database className="h-3 w-3" />{t.dbName}</span>
                                            <span className="flex items-center gap-1"><Store className="h-3 w-3" />{t._count.businesses} business{t._count.businesses === 1 ? "" : "es"}</span>
                                            <span className="flex items-center gap-1"><Smartphone className="h-3 w-3" />{t._count.sessions} number{t._count.sessions === 1 ? "" : "s"}</span>
                                            {t.contactName && <span>{t.contactName}{t.contactPhone ? ` · ${t.contactPhone}` : ""}</span>}
                                        </div>
                                        {t.status === "FAILED" && t.lastError && (
                                            <div className="mt-1 truncate text-xs text-destructive">{t.lastError}</div>
                                        )}
                                    </div>
                                    <ChevronRight className="hidden h-5 w-5 text-muted-foreground sm:block" />
                                </CardContent>
                            </Card>
                        </Link>
                    ))}
                </div>
            )}
        </div>
    );
}
