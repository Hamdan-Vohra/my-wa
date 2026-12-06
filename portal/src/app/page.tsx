import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ROLE_LABELS } from "@/modules/business/portal/permissions";
import { currentUser } from "@portal/lib/auth";
import { LogoutButton } from "@portal/components/logout-button";

export const dynamic = "force-dynamic";

/** After login: straight to the only business, or pick one. */
export default async function Home() {
    const user = await currentUser();
    if (!user) redirect("/login");
    if (user.businesses.length === 1) redirect(`/b/${user.businesses[0].id}`);
    return (
        <main className="mx-auto max-w-xl px-4 py-12 space-y-6">
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-2xl font-bold">{user.tenant.name}</h1>
                    <p className="text-sm text-muted-foreground">Hi {user.name}, choose a business</p>
                </div>
                <LogoutButton />
            </div>
            <div className="grid gap-3">
                {user.businesses.map((b) => (
                    <Link key={b.id} href={`/b/${b.id}`}>
                        <Card className="hover:border-primary transition-colors">
                            <CardHeader>
                                <CardTitle className="text-base">{b.name}</CardTitle>
                                <CardDescription>{ROLE_LABELS[b.role]}{b.status === "PAUSED" ? " · bot paused" : ""}</CardDescription>
                            </CardHeader>
                            <CardContent className="hidden" />
                        </Card>
                    </Link>
                ))}
            </div>
        </main>
    );
}
