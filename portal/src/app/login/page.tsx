"use client";

import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { KeyRound, Loader2, MessageCircle } from "lucide-react";

type Step = "phone" | "code" | "password" | "choose";

async function post(url: string, data: object) {
    try {
        const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
        return (await res.json()) as { status: boolean; message?: string; data?: { next?: string; choose?: { accountId: string; name: string }[] } };
    } catch {
        return { status: false, message: "Network error. Check your connection." };
    }
}

export default function LoginPage() {
    const [step, setStep] = useState<Step>("phone");
    const [phone, setPhone] = useState("");
    const [code, setCode] = useState("");
    const [password, setPassword] = useState("");
    const [choices, setChoices] = useState<{ accountId: string; name: string }[]>([]);
    const [busy, setBusy] = useState(false);

    const done = (r: Awaited<ReturnType<typeof post>>) => {
        if (!r.status) { toast.error(r.message ?? "Login failed"); return; }
        if (r.data?.choose) { setChoices(r.data.choose); setStep("choose"); return; }
        window.location.href = r.data?.next ?? "/";
    };
    const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };

    const sendCode = () => run(async () => {
        const r = await post("/api/auth/code", { phone });
        if (!r.status) { toast.error(r.message ?? "Could not send a code"); return; }
        setCode("");
        setStep("code");
    });

    return (
        <main className="flex min-h-screen items-center justify-center px-4 py-10">
            <Card className="w-full max-w-sm">
                <CardHeader>
                    <CardTitle>Business portal</CardTitle>
                    <CardDescription>
                        {step === "phone" && "Log in with the WhatsApp number on your venue's staff list."}
                        {step === "code" && "If this number is on a staff list, a 6-digit code is on its way on WhatsApp from your venue's number."}
                        {step === "password" && "Use the password you set on your account page."}
                        {step === "choose" && "Your number works for more than one client. Which one?"}
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {(step === "phone" || step === "password") && (
                        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (step === "phone") sendCode(); else run(async () => done(await post("/api/auth/password", { phone, password }))); }}>
                            <div className="space-y-1.5">
                                <Label htmlFor="phone">WhatsApp number</Label>
                                <Input id="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+923001234567" value={phone} onChange={(e) => setPhone(e.target.value)} required />
                            </div>
                            {step === "password" && (
                                <div className="space-y-1.5">
                                    <Label htmlFor="password">Password</Label>
                                    <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                                </div>
                            )}
                            <Button type="submit" className="w-full" disabled={busy}>
                                {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : step === "phone" ? <MessageCircle className="h-4 w-4 mr-2" /> : <KeyRound className="h-4 w-4 mr-2" />}
                                {step === "phone" ? "Send code on WhatsApp" : "Log in"}
                            </Button>
                            <button type="button" className="w-full text-sm text-muted-foreground hover:text-foreground" onClick={() => setStep(step === "phone" ? "password" : "phone")}>
                                {step === "phone" ? "Use my password instead" : "Get a code on WhatsApp instead"}
                            </button>
                        </form>
                    )}

                    {step === "code" && (
                        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(async () => done(await post("/api/auth/verify", { phone, code }))); }}>
                            <div className="space-y-1.5">
                                <Label htmlFor="code">Code</Label>
                                <Input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456" className="text-center text-lg tracking-[0.4em]"
                                    value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} autoFocus required />
                            </div>
                            <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
                                {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Log in
                            </Button>
                            <div className="flex justify-between text-sm text-muted-foreground">
                                <button type="button" className="hover:text-foreground" onClick={() => setStep("phone")}>Change number</button>
                                <button type="button" className="hover:text-foreground" disabled={busy} onClick={sendCode}>Send again</button>
                            </div>
                            <p className="text-xs text-muted-foreground">
                                No code after a minute? The venue&apos;s WhatsApp number may be offline: <button type="button" className="underline" onClick={() => setStep("password")}>use your password</button>.
                            </p>
                        </form>
                    )}

                    {step === "choose" && (
                        <div className="grid gap-2">
                            {choices.map((c) => (
                                <Button key={c.accountId} variant="outline" disabled={busy} onClick={() => run(async () => done(await post("/api/auth/select", { accountId: c.accountId })))}>
                                    {c.name}
                                </Button>
                            ))}
                        </div>
                    )}
                </CardContent>
            </Card>
        </main>
    );
}
