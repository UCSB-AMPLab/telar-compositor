/**
 * This module is the one check in front of the administrator area.
 *
 * `adminMiddleware` runs on the area's layout. It reads the person's row from
 * the database on this request, never from the session cookie, and lets the
 * request through only when that row says the person is an administrator now.
 * Everyone else (signed out, an author, an instructor, a removed
 * administrator) gets the same 404 as an address that does not exist, so
 * nobody can learn from the answer that the area is there.
 *
 * Middleware runs only for a route that has a loader or an action, and an
 * action can be called without its page, so every loader and action under
 * `/admin` also calls `requireAdmin` as its first statement.
 *
 * @version v1.6.0-beta
 */

import { createContext } from "react-router";
import type { MiddlewareFunction } from "react-router";
import { NOT_ADMINISTRATOR, requireActor } from "~/lib/admin-record.server";
import type { getDb } from "~/lib/db.server";
import { isAdministrator } from "~/lib/roles.server";
import { readSignedInUser, type AuthenticatedUser } from "~/middleware/auth.server";

/** The administrator whose request this is; null until the middleware has run. */
export const adminContext = createContext<AuthenticatedUser | null>(null);

/**
 * The answer for everyone who is not an administrator, and for an address in
 * the area that names nothing. Loaders and actions throw it; a component
 * cannot import this module.
 */
export function notFound(): Response {
  return new Response("Not Found", { status: 404 });
}

export const adminMiddleware: MiddlewareFunction = async ({ request, context }, next) => {
  const env = context.cloudflare.env as Env;
  const user = await readSignedInUser(request, env);
  if (!user || !isAdministrator(user)) throw notFound();
  context.set(adminContext, user);
  return next();
};

/**
 * The administrator behind this request. Throws the 404 when the middleware
 * did not set one, so a loader or action reached without it does nothing.
 */
export function requireAdmin(context: {
  get(key: typeof adminContext): AuthenticatedUser | null;
}): AuthenticatedUser {
  const user = context.get(adminContext);
  if (!user || !isAdministrator(user)) throw notFound();
  return user;
}

/**
 * For the catch of a change an administrator asked for: throws the 404 when
 * the change was refused because the role was removed after this request was
 * let through, and the error itself otherwise.
 */
export function refuseFormerAdmin(err: unknown): never {
  throw err instanceof Error && err.message === NOT_ADMINISTRATOR ? notFound() : err;
}

/**
 * Reads the person's row again, for an action that waited for the request's
 * body: the middleware checked the role before the body arrived, and a role
 * removed meanwhile must not be answered with the old context. Throws the 404
 * for someone who is no longer an administrator.
 */
export async function requireStillAdmin(db: ReturnType<typeof getDb>, adminId: number): Promise<void> {
  await requireActor(db, adminId).catch(refuseFormerAdmin);
}
