import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ROLE_LABELS } from "@/modules/business/portal/permissions";
import { currentUser } from "@portal/lib/auth";
import { BusinessNav } from "@portal/components/business-nav";
import { LogoutButton } from "@portal/components/logout-button";

export const dynamic = "force-dynamic";

export default async function BusinessLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
    const user = await currentUser();
    if (!user) redirect("/login");
    const { businessId } = await params;
    const business = user.businesses.find((b) => b.id === businessId);
    if (!business) notFound(); // not theirs: same answer as a business that doesn't exist

    return (
        <div className="min-h-screen">
            <header className="border-b">
                <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                        <div className="font-semibold truncate">{business.name}</div>
                        <div className="text-xs text-muted-foreground truncate">
                            {user.name} · {ROLE_LABELS[business.role]}
                            {user.businesses.length > 1 && <> · <Link href="/" className="underline">switch business</Link></>}
                        </div>
                    </div>
                    <LogoutButton />
                </div>
            </header>
            <div className="mx-auto grid max-w-6xl gap-6 px-4 py-6 md:grid-cols-[200px_1fr]">
                <aside><BusinessNav business={business} /></aside>
                <main className="min-w-0">
                    {business.status === "PAUSED" && (
                        <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">The WhatsApp bot is paused for this business.</div>
                    )}
                    {user.tenant.status === "PAUSED" && (
                        <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">Your account is paused: the WhatsApp bot doesn&apos;t answer customers right now.</div>
                    )}
                    {children}
                </main>
            </div>
        </div>
    );
}
