import Link from "next/link";

export default function NotFound() {
    return (
        <main className="flex min-h-screen flex-col items-center justify-center gap-3 px-4 text-center">
            <h1 className="text-xl font-semibold">Page not found</h1>
            <p className="text-sm text-muted-foreground">It doesn&apos;t exist, or your account can&apos;t open it.</p>
            <Link href="/" className="text-sm underline">Go to start</Link>
        </main>
    );
}
