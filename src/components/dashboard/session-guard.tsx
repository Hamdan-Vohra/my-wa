"use client";

import { useSession } from "./session-provider";
import { Bot, QrCode, Building2, ShieldCheck } from "lucide-react";
import { ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";

/**
 * access:
 * - "data" (default): raw WhatsApp data (chats, contacts, groups, sending). Hidden for BUSINESS
 *   sessions and for sessions the user neither owns nor has been shared (SUPERADMIN included).
 * - "messaging": generic automation (auto-replies). Hidden for BUSINESS sessions only.
 * - "manage": session management. Always shown.
 */
export function SessionGuard({ children, access = "data" }: { children: ReactNode; access?: "data" | "messaging" | "manage" }) {
    const { sessionId, loading, sessions } = useSession();
    const t = useTranslations("sessions.guard");

    if (loading) {
        return <div className="flex h-full items-center justify-center p-8">{t("loading")}</div>;
    }

    if (!sessionId) {
        return (
            <div className="flex h-full flex-col items-center justify-center space-y-6 text-center p-8">
                <div className="rounded-full bg-green-100 p-6">
                    <QrCode className="h-12 w-12 text-green-600" />
                </div>
                <div className="space-y-2 max-w-md">
                    <h2 className="text-2xl font-bold tracking-tight">{t("noActiveTitle")}</h2>
                    <p className="text-gray-500">
                        {t("noActiveDescription")}
                    </p>
                </div>

                {sessions.length === 0 && (
                    <div className="flex flex-col gap-2">
                        <p className="text-sm text-gray-500">{t("noSessionsYet")}</p>
                        <Link href="/dashboard/sessions">
                            <Button variant="outline">{t("createSession")}</Button>
                        </Link>
                    </div>
                )}
            </div>
        );
    }

    const current = sessions.find((s) => s.sessionId === sessionId);
    const isBusiness = current?.mode === "BUSINESS";
    const blocked =
        (access === "data" && (isBusiness || current?.canReadData === false)) ||
        (access === "messaging" && isBusiness);

    if (blocked) {
        const Icon = isBusiness ? Building2 : ShieldCheck;
        return (
            <div className="flex h-full flex-col items-center justify-center space-y-4 text-center p-8">
                <div className="rounded-full bg-primary/10 p-6">
                    <Icon className="h-12 w-12 text-primary" />
                </div>
                <div className="space-y-2 max-w-md">
                    <h2 className="text-2xl font-bold tracking-tight">{t(isBusiness ? "businessTitle" : "privateTitle")}</h2>
                    <p className="text-muted-foreground">{t(isBusiness ? "businessDescription" : "privateDescription")}</p>
                </div>
            </div>
        );
    }

    return <>{children}</>;
}

