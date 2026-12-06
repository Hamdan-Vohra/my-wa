import { NextResponse, type NextRequest } from "next/server";

/*
 * The portal's own proxy. It must exist: without it Next.js falls back to WA-AKG's root middleware.ts
 * (its admin login), which has no business here. Pages check the session themselves; this only sends
 * visitors without a session cookie to /login early.
 */
export function proxy(request: NextRequest) {
    const { pathname } = request.nextUrl;
    if (pathname === "/login" || pathname.startsWith("/api/")) return NextResponse.next();
    if (!request.cookies.get("bp_session")) return NextResponse.redirect(new URL("/login", request.url));
    return NextResponse.next();
}

export const config = {
    matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|svg|ico|jpg|webp)$).*)"],
};
