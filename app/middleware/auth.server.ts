/**
 * Auth guard middleware for _app layout, and the session read it shares with
 * the administrator area.
 *
 * - No session → redirect to /signin.
 * - A session that has run out, or a user not found in D1 → destroy session,
 *   redirect to /signin.
 * - A session made before the account was last suspended → the same, also once
 *   the account is restored.
 * - A suspended account → the same, with the reason, which that page explains.
 * - Token near expiry → auto-refresh before setting context.
 * - Sets authenticated user on context via userContext RouterContext key.
 *
 * @version v1.6.0-beta
 */

import { redirect, createContext } from "react-router";
import type { MiddlewareFunction } from "react-router";
import { createSessionStorage } from "~/lib/session.server";
import { maybeRefreshToken } from "~/lib/auth.server";
import { SUSPENDED_SIGN_IN } from "~/lib/account-state.server";
import { getDb } from "~/lib/db.server";
import { users } from "~/db/schema";
import { eq } from "drizzle-orm";
import { isSessionCurrent, isSessionLifetimeValid } from "../../workers/auth";

export type AuthenticatedUser = typeof users.$inferSelect;

/** Type-safe context key for the authenticated user */
export const userContext = createContext<AuthenticatedUser | null>(null);

/**
 * What the session cookie says about the caller, read from the database on
 * every call. `hadSession` is true when the cookie named a person, so a caller
 * that turns the person away can also clear a cookie that no longer works.
 * `suspended` is true when the account it names is suspended: `user` is then
 * null, as for any session that is not a sign-in.
 */
export async function readSession(request: Request, env: Env) {
  const sessionStorage = createSessionStorage(env.SESSION_SECRET);
  const session = await sessionStorage.getSession(request.headers.get("Cookie"));
  const userId = session.get("userId") as number | undefined;
  const none = { user: null, session, sessionStorage, hadSession: Boolean(userId), suspended: false };

  if (!userId) return none;

  // Enforce the server-side session lifetime on the HTTP path too, using the
  // SAME guard the websocket auth applies (workers/auth.ts). A token with no
  // enforceable lifetime (legacy cookies minted before createdAt was stamped)
  // or one past its 7-day window is not a sign-in, rather than staying
  // authenticated over HTTP while the collaboration socket silently rejects it.
  const createdAt = session.get("createdAt") as string | undefined;
  const expires = session.get("expires") as string | undefined;
  if (!isSessionLifetimeValid(createdAt, expires)) return none;

  const db = getDb(env.DB);
  const userRows = await db
    .select()
    .from(users)
    .where(eq(users.id, Number(userId)))
    .limit(1);

  // A deleted account's row is a tombstone, not an account: a cookie left
  // open in another browser is not a sign-in for it, like one for a row that
  // is gone.
  if (userRows.length === 0 || userRows[0].deleted_at) return none;

  if (userRows[0].suspended_at) return { ...none, suspended: true };

  // Restoring an account does not bring back the sessions made before it was
  // suspended: a copied cookie stays refused, as one that has run out.
  if (!isSessionCurrent(createdAt, userRows[0].sessions_from)) return none;

  return { ...none, user: userRows[0] as AuthenticatedUser };
}

/**
 * The redirect to sign-in for a session that names nobody. A cookie that named
 * a person is cleared with it: the sign-in page reads the cookie alone, and
 * would take it for a signed-in person and send them to their dashboard. A
 * suspended person goes to the page that says so, whatever `address` is.
 */
export async function redirectToSignIn(
  address: string,
  { session, sessionStorage, hadSession, suspended }: Awaited<ReturnType<typeof readSession>>,
): Promise<Response> {
  if (!hadSession) return redirect(address);
  return redirect(suspended ? SUSPENDED_SIGN_IN : address, {
    headers: { "Set-Cookie": await sessionStorage.destroySession(session) },
  });
}

/**
 * The person the session cookie names, read from the database now, or null
 * when the cookie is missing, expired, or names an account that is gone or
 * suspended. It refreshes no token and sets no cookie, so a caller that only
 * needs to know who is asking, and what the row says at this moment, can use
 * it.
 */
export async function readSignedInUser(
  request: Request,
  env: Env,
): Promise<AuthenticatedUser | null> {
  return (await readSession(request, env)).user;
}

export const authMiddleware: MiddlewareFunction = async ({ request, context }, next) => {
  const env = context.cloudflare.env as Env;
  const read = await readSession(request, env);
  const { user, session, sessionStorage } = read;

  if (!user) throw await redirectToSignIn("/signin", read);

  // Auto-refresh token if near expiry. A failed or expired refresh throws a
  // redirect to /signin?reason=session_expired — but that redirect MUST also
  // clear this session cookie. Otherwise the still-valid cookie makes /signin
  // bounce the user straight back to an _app route, which fails the refresh
  // again, and the two routes ping-pong until the browser gives up
  // (ERR_TOO_MANY_REDIRECTS). Re-throw with destroySession so an expired
  // session becomes a clean logout, consistent with the exits above.
  let refreshedUser: AuthenticatedUser;
  try {
    refreshedUser = await maybeRefreshToken(user, env);
  } catch (thrown) {
    if (thrown instanceof Response && thrown.status >= 300 && thrown.status < 400) {
      throw redirect(thrown.headers.get("Location") ?? "/signin?reason=session_expired", {
        headers: {
          "Set-Cookie": await sessionStorage.destroySession(session),
        },
      });
    }
    throw thrown;
  }

  // Set user on context for child loaders/actions
  context.set(userContext, refreshedUser);

  return next();
};
