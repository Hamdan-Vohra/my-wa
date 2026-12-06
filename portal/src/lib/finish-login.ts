import type { NextRequest } from "next/server";
import { clientIp, ok } from "./http";
import { createSession, secureCookies, signPending } from "./session";

/** After a code or password check: log straight in, or ask which client when the phone has several. */
export async function finishLogin(request: NextRequest, accounts: { id: string; tenant: { name: string } }[]) {
    const secure = secureCookies(request.headers);
    if (accounts.length === 1) {
        const c = await createSession(accounts[0].id, { ip: clientIp(request), userAgent: request.headers.get("user-agent"), secure });
        return ok({ next: "/" }, [c]);
    }
    return ok({ choose: accounts.map((a) => ({ accountId: a.id, name: a.tenant.name })) }, [signPending(accounts.map((a) => a.id), secure)]);
}
