/**
 * Suspending an account and restoring it.
 *
 * A suspended person is signed out and cannot sign in or edit; memberships,
 * sites, courses, repositories and published sites stay as they are. The
 * refusal itself is made wherever a person is recognized
 * (`~/lib/account-state.server`, `~/middleware/auth.server`, and
 * `MEMBER_ROLE_SQL` in `workers/auth.ts`), from the row this module writes.
 *
 * Each change and its entry in the record are one batch. The entry says that
 * the account was suspended and never why: the reason is on the account's row,
 * for administrators, until the account is restored or deleted. It is in no
 * log and no error.
 *
 * `sessions_from` is set with the suspension and stays after a restore, so
 * that no session made before it works again; a second suspension moves it.
 *
 * @version v1.6.0-beta
 */

import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { project_members, users } from "~/db/schema";
import { actorIsAdmin, adminEntry, changed, requireActor, type PersonShown } from "~/lib/admin-record.server";
import { evictMembers } from "~/lib/course-membership.server";
import type { getDb } from "~/lib/db.server";
import { SUSPENSION_REASON_LIMIT, noteChars, normalizeNote } from "~/lib/note-limit";

type Db = ReturnType<typeof getDb>;

export type SuspendResult = "ok" | "already" | "not_found" | "administrator" | "reason_required" | "reason_too_long";
export type RestoreResult = "ok" | "already" | "not_found";

async function stateOf(db: Db, userId: number) {
  const rows = await db.all<{ suspended_at: string | null; admin_since: string | null }>(
    sql`SELECT suspended_at, admin_since FROM users WHERE id = ${userId} AND deleted_at IS NULL`,
  );
  return rows[0] ?? null;
}

/** Why a suspension does not apply, or null when it would. */
async function whyNotSuspended(db: Db, userId: number): Promise<SuspendResult | null> {
  const row = await stateOf(db, userId);
  if (!row) return "not_found";
  if (row.suspended_at !== null) return "already";
  return row.admin_since !== null ? "administrator" : null;
}

/**
 * Suspends a live account that is not an administrator's. The change names
 * those conditions in its own WHERE, so of two administrators who act at once
 * one makes the change and the other gets `already`, and an account made an
 * administrator meanwhile is left alone. Throws when `adminId` is not an
 * administrator: callers check that first.
 */
export async function suspendAccount(db: Db, adminId: number, userId: number, reason: string): Promise<SuspendResult> {
  const kept = normalizeNote(reason).trim();
  const problem = !kept ? "reason_required" : noteChars(kept) > SUSPENSION_REASON_LIMIT ? "reason_too_long" : null;
  if (!problem) {
    const now = new Date().toISOString();
    const [change] = await db.batch([
      db.update(users)
        .set({ suspended_at: now, sessions_from: now, suspended_by: adminId, suspension_reason: kept, updated_at: now })
        .where(and(eq(users.id, userId), isNull(users.deleted_at), isNull(users.admin_since), isNull(users.suspended_at), actorIsAdmin(adminId))),
      adminEntry(db, { adminId, action: "account_suspended", subjectType: "user", subjectRef: String(userId), now }),
    ]);
    if (changed(change) === 1) return "ok";
  }
  await requireActor(db, adminId);
  // An account already suspended says so first: a better reason changes nothing.
  return (await whyNotSuspended(db, userId)) ?? problem ?? "already";
}

/**
 * Lets a suspended person sign in again; the sessions made before now stay
 * refused, whatever recorded the suspension. Of two administrators who act at
 * once, one makes the change. Throws when `adminId` is not an administrator.
 */
export async function restoreAccount(db: Db, adminId: number, userId: number): Promise<RestoreResult> {
  const now = new Date().toISOString();
  const [change] = await db.batch([
    db.update(users)
      .set({ suspended_at: null, suspended_by: null, suspension_reason: null, sessions_from: now, updated_at: now })
      .where(and(eq(users.id, userId), isNull(users.deleted_at), isNotNull(users.suspended_at), actorIsAdmin(adminId))),
    adminEntry(db, { adminId, action: "account_restored", subjectType: "user", subjectRef: String(userId), now }),
  ]);
  if (changed(change) === 1) return "ok";
  await requireActor(db, adminId);
  return (await stateOf(db, userId)) ? "already" : "not_found";
}

/**
 * Closes the person's open connections on every site they belong to. It never
 * fails: the suspension is stored by then, and a connection this does not
 * reach is closed when the site's object next rereads the membership.
 */
export async function closeConnections(env: Pick<Env, "COLLABORATION" | "SESSION_SECRET">, db: Db, userId: number): Promise<void> {
  try {
    const sites = await db.select({ projectId: project_members.project_id }).from(project_members).where(eq(project_members.user_id, userId));
    const failed = await evictMembers(env, sites.map((s) => ({ projectId: s.projectId, userId })));
    if (failed.length > 0) console.warn(`[suspension] connections not closed on ${failed.length} of ${sites.length} sites`);
  } catch (err) {
    console.warn("[suspension] connections not closed:", err instanceof Error ? err.name : "unknown");
  }
}

export interface Suspension {
  at: string;
  /** Null when no administrator is named, as for one made from the command line. */
  by: PersonShown | null;
  reason: string | null;
}

/** What a read of an account (`u`) adds to know its suspension: these columns, and this join. */
export const suspensionColumns = sql.raw(`u.suspended_at, u.suspension_reason, sb.id AS suspended_by_id,
  sb.github_name AS suspended_by_name, sb.github_login AS suspended_by_login, sb.deleted_at AS suspended_by_deleted`);
export const suspensionJoin = sql.raw("LEFT JOIN users sb ON sb.id = u.suspended_by");

export interface SuspensionRow {
  suspended_at: string | null;
  suspension_reason: string | null;
  suspended_by_id: number | null;
  suspended_by_name: string | null;
  suspended_by_login: string | null;
  suspended_by_deleted: string | null;
}

/** Who suspended the account, when, and why, for administrators; null while it is in use. */
export function suspensionOf(row: SuspensionRow): Suspension | null {
  if (row.suspended_at === null) return null;
  const deleted = row.suspended_by_deleted !== null;
  return {
    at: row.suspended_at,
    by: row.suspended_by_id === null
      ? null
      : { id: row.suspended_by_id, name: deleted ? null : row.suspended_by_name || row.suspended_by_login, deleted },
    reason: row.suspension_reason,
  };
}
