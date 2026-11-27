import { NextResponse, NextRequest } from "next/server";
import { getAuthenticatedUser, isAdmin, SESSION_MODE } from "@/lib/api-auth";
import { setSessionMode } from "@/modules/business/session-mode";

/**
 * PUT /api/sessions/{sessionId}/mode  { mode: "PERSONAL" | "BUSINESS", confirm?: true }
 * SUPERADMIN only. Switching to BUSINESS permanently deletes the session's stored chats,
 * contacts, groups, labels, broadcasts, scheduled messages, auto-replies, webhooks and media,
 * so `confirm: true` is required.
 */
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    const { sessionId } = await params;
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }
        if (!isAdmin(user.role)) {
            return NextResponse.json({ status: false, message: "Forbidden - SUPERADMIN only", error: "Forbidden - SUPERADMIN only" }, { status: 403 });
        }

        const body = await request.json().catch(() => ({}));
        const mode = body?.mode;
        if (mode !== SESSION_MODE.PERSONAL && mode !== SESSION_MODE.BUSINESS) {
            return NextResponse.json({ status: false, message: "mode must be PERSONAL or BUSINESS", error: "Invalid mode" }, { status: 400 });
        }
        if (mode === SESSION_MODE.BUSINESS && body?.confirm !== true) {
            return NextResponse.json({
                status: false,
                message: "Switching to BUSINESS permanently deletes this session's stored chats, contacts, groups and media. Resend with confirm: true.",
                error: "Confirmation required",
            }, { status: 400 });
        }

        const result = await setSessionMode(sessionId, mode);
        return NextResponse.json({ status: true, message: `Session mode set to ${mode}`, data: result });
    } catch (e: unknown) {
        if (e instanceof Error && e.message === "Session not found") {
            return NextResponse.json({ status: false, message: "Session not found", error: "Session not found" }, { status: 404 });
        }
        console.error("Set session mode error:", e);
        return NextResponse.json({ status: false, message: "Failed to set session mode", error: "Failed to set session mode" }, { status: 500 });
    }
}
