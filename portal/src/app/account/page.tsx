import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ROLE_LABELS } from "@/modules/business/portal/permissions";
import { currentUser } from "@portal/lib/auth";
import { AccountForms } from "@portal/components/account-forms";
import { ChevronLeft } from "lucide-react";

export const dynamic = "force-dynamic";
export const metadata = { title: "My account" };

export default async function AccountPage() {
    const user = await currentUser();
    if (!user) redirect("/login");
    return (
        <main className="mx-auto max-w-2xl space-y-6 px-4 py-8">
            <Link href={user.businesses.length === 1 ? `/b/${user.businesses[0].id}` : "/"} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <ChevronLeft className="h-3 w-3" /> Back
            </Link>
            <h1 className="text-2xl font-bold">My account</h1>
            <Card>
                <CardHeader><CardTitle className="text-base">{user.name}</CardTitle></CardHeader>
                <CardContent className="space-y-1 text-sm">
                    <div>WhatsApp: +{user.phone}</div>
                    <div className="text-muted-foreground">{user.tenant.name}</div>
                    <ul className="pt-2 text-muted-foreground">
                        {user.businesses.map((b) => <li key={b.id}>{b.name}: {ROLE_LABELS[b.role]}{b.canVerifyPayments && b.role !== "OWNER" ? ", approves payments" : ""}</li>)}
                    </ul>
                    <p className="pt-2 text-xs text-muted-foreground">Your name, number and role come from the venue&apos;s staff list. Ask the owner or WA-AKG admin to change them.</p>
                </CardContent>
            </Card>
            <AccountForms hasPassword={user.hasPassword} />
        </main>
    );
}
