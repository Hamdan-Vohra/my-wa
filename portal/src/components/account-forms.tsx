"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { LogoutButton } from "./logout-button";

interface SessionRow { id: string; createdAt: string; lastSeenAt: string; ip: string | null; userAgent: string | null; current: boolean }

const device = (ua: string | null) => {
    if (!ua) return "Unknown device";
    const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone / iPad" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Other";
    const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
    return `${browser} on ${os}`;
};

async function send(url: string, method: string, data?: object) {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
    return (await res.json()) as { status: boolean; message?: string; data?: unknown };
}

export function AccountForms({ hasPassword: initial }: { hasPassword: boolean }) {
    const [hasPassword, setHasPassword] = useState(initial);
    const [current, setCurrent] = useState("");
    const [next, setNext] = useState("");
    const [repeat, setRepeat] = useState("");
    const [busy, setBusy] = useState(false);
    const [sessions, setSessions] = useState<SessionRow[]>([]);

    const loadSessions = useCallback(async () => {
        const r = await fetch("/api/account/sessions", { cache: "no-store" }).then((x) => x.json()).catch(() => null);
        if (r?.status) setSessions(r.data);
    }, []);
    useEffect(() => {
        let cancelled = false;
        fetch("/api/account/sessions", { cache: "no-store" }).then((x) => x.json()).then((r) => { if (!cancelled && r?.status) setSessions(r.data); }).catch(() => undefined);
        return () => { cancelled = true; };
    }, []);

    const savePassword = async () => {
        if (next !== repeat) { toast.error("The new passwords don't match"); return; }
        setBusy(true);
        try {
            const r = await send("/api/account/password", "POST", { current, next });
            if (!r.status) { toast.error(r.message ?? "Could not save"); return; }
            toast.success(hasPassword ? "Password changed" : "Password set");
            setHasPassword(true);
            setCurrent(""); setNext(""); setRepeat("");
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Card>
                <CardHeader>
                    <CardTitle className="text-base">{hasPassword ? "Change password" : "Set a password"}</CardTitle>
                    <CardDescription>For logging in when the venue&apos;s WhatsApp number is offline and no code can be sent.</CardDescription>
                </CardHeader>
                <CardContent>
                    <form className="grid gap-3 sm:max-w-sm" onSubmit={(e) => { e.preventDefault(); savePassword(); }}>
                        {hasPassword && (
                            <div className="space-y-1.5">
                                <Label htmlFor="current">Current password</Label>
                                <Input id="current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
                            </div>
                        )}
                        <div className="space-y-1.5">
                            <Label htmlFor="next">New password</Label>
                            <Input id="next" type="password" autoComplete="new-password" minLength={8} maxLength={72} value={next} onChange={(e) => setNext(e.target.value)} required />
                            <p className="text-[11px] text-muted-foreground">At least 8 characters</p>
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor="repeat">Repeat new password</Label>
                            <Input id="repeat" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
                        </div>
                        <Button type="submit" disabled={busy || next.length < 8} className="w-fit">
                            {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Save password
                        </Button>
                    </form>
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="flex flex-row items-start justify-between space-y-0 gap-2">
                    <div>
                        <CardTitle className="text-base">Devices</CardTitle>
                        <CardDescription>Where you&apos;re logged in. Sessions end after 7 days.</CardDescription>
                    </div>
                    <LogoutButton all label="Log out everywhere" />
                </CardHeader>
                <CardContent>
                    <ul className="divide-y text-sm">
                        {sessions.map((s) => (
                            <li key={s.id} className="flex items-center justify-between gap-2 py-2.5">
                                <div>
                                    <div className="font-medium">{device(s.userAgent)}{s.current && <span className="ml-2 text-xs text-green-600">this device</span>}</div>
                                    <div className="text-xs text-muted-foreground">Last active {new Date(s.lastSeenAt).toLocaleString()}{s.ip ? ` · ${s.ip}` : ""}</div>
                                </div>
                                {!s.current && (
                                    <Button variant="ghost" size="sm" onClick={async () => {
                                        const r = await send("/api/account/sessions", "DELETE", { id: s.id });
                                        if (r.status) { toast.success("Logged out that device"); loadSessions(); } else toast.error(r.message ?? "Failed");
                                    }}>Log out</Button>
                                )}
                            </li>
                        ))}
                    </ul>
                </CardContent>
            </Card>
        </>
    );
}
