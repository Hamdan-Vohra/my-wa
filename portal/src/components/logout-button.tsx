"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { LogOut } from "lucide-react";

export function LogoutButton({ all = false, label }: { all?: boolean; label?: string }) {
    const [busy, setBusy] = useState(false);
    const router = useRouter();
    return (
        <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
            setBusy(true);
            await fetch("/api/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ all }) }).catch(() => undefined);
            router.replace("/login");
            router.refresh();
        }}>
            <LogOut className="h-4 w-4 mr-1" /> {label ?? "Log out"}
        </Button>
    );
}
