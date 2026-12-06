import { authed, ok } from "@portal/lib/http";

/** GET /api/me: the logged-in user and the businesses they can open. */
export const GET = authed(async ({ user }) => ok(user));
