import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";

/** Business Automation is SUPERADMIN only (plan D5); the API enforces the same rule. */
export default async function BusinessLayout({ children }: { children: React.ReactNode }) {
    const session = await auth();
    if (session?.user?.role !== "SUPERADMIN") redirect("/dashboard");
    return <>{children}</>;
}
