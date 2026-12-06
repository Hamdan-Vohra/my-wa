"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, CalendarDays, LayoutDashboard, MessagesSquare, Settings, UserRound, Users } from "lucide-react";
import { can, type BusinessAccess, type Permission } from "@/modules/business/portal/permissions";

const ITEMS: { href: string; label: string; icon: typeof CalendarDays; perm: Permission; soon?: string }[] = [
    { href: "", label: "Overview", icon: LayoutDashboard, perm: "bookings.view" },
    { href: "/bookings", label: "Bookings", icon: CalendarDays, perm: "bookings.view", soon: "6b" },
    { href: "/customers", label: "Customers", icon: Users, perm: "customers.view", soon: "6c" },
    { href: "/chats", label: "Chats", icon: MessagesSquare, perm: "chats.view", soon: "6c" },
    { href: "/analytics", label: "Analytics", icon: BarChart3, perm: "analytics.view", soon: "6d" },
    { href: "/settings", label: "Staff & settings", icon: Settings, perm: "settings.manage", soon: "later" },
];

/** Left menu (top bar on phones). Items the user's role can't use are not shown. */
export function BusinessNav({ business }: { business: BusinessAccess }) {
    const path = usePathname();
    const base = `/b/${business.id}`;
    return (
        <nav className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
            {ITEMS.filter((i) => can(business, i.perm)).map((i) => {
                const href = base + i.href;
                const active = path === href;
                const Icon = i.icon;
                if (i.soon) {
                    return (
                        <span key={i.href} className="flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground/60 cursor-default" title={`Coming in phase ${i.soon}`}>
                            <Icon className="h-4 w-4" /> {i.label} <span className="ml-auto text-[10px] uppercase">soon</span>
                        </span>
                    );
                }
                return (
                    <Link key={i.href} href={href} className={`flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm ${active ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted"}`}>
                        <Icon className="h-4 w-4" /> {i.label}
                    </Link>
                );
            })}
            <Link href="/account" className={`flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm md:mt-4 ${path === "/account" ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted"}`}>
                <UserRound className="h-4 w-4" /> My account
            </Link>
        </nav>
    );
}
