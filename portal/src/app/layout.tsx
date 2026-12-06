import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";
import "./globals.css";

export const metadata: Metadata = {
    title: { default: "Business Portal", template: "%s | Business Portal" },
    description: "Bookings, customers and chats for your venue.",
    robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en">
            <body className="min-h-screen bg-background text-foreground antialiased">
                {children}
                <Toaster richColors position="top-center" />
            </body>
        </html>
    );
}
