/**
 * Whether an account, and a session that names it, may be used now. A deleted
 * account is a tombstone, and a suspended one keeps everything it has while
 * its person may not sign in or change anything. Restoring the account does
 * not bring back the sessions made before the suspension. Each place that
 * reads the session cookie itself asks here.
 *
 * @version v1.6.0-beta
 */

import { and, eq, isNull, sql } from "drizzle-orm";
import { isSessionCurrent } from "../../workers/auth";
import { users } from "~/db/schema";
import type { getDb } from "~/lib/db.server";

type Db = ReturnType<typeof getDb>;

/** Where a suspended person is sent: the sign-in page, which says so. */
export const SUSPENDED_SIGN_IN = "/signin?reason=suspended";

/**
 * The condition for an account its person may use: neither deleted nor
 * suspended. Every write a person makes to their own row carries it.
 */
export function usableAccount(userId: number) {
  return and(eq(users.id, userId), isNull(users.deleted_at), isNull(users.suspended_at));
}

/** Whether the account is suspended now, for a caller that has to say why it refused. */
export async function isSuspended(db: Db, userId: number): Promise<boolean> {
  const rows = await db.all(sql`SELECT 1 FROM users WHERE id = ${userId} AND suspended_at IS NOT NULL`);
  return rows.length > 0;
}

/**
 * What a session cookie that names `userId` is worth: `usable`, `suspended`,
 * or `ended`, for an account that is gone and for a session made before the
 * account was last suspended. `createdAt` is the cookie's own, unchecked.
 */
export async function sessionStanding(db: Db, userId: number, createdAt: unknown): Promise<"usable" | "suspended" | "ended"> {
  const [row] = await db.all<{ deleted_at: string | null; suspended_at: string | null; sessions_from: string | null }>(
    sql`SELECT deleted_at, suspended_at, sessions_from FROM users WHERE id = ${userId}`,
  );
  if (!row || row.deleted_at !== null) return "ended";
  if (row.suspended_at !== null) return "suspended";
  return isSessionCurrent(createdAt, row.sessions_from) ? "usable" : "ended";
}
