/**
 * This module decides what a person is on this deployment: superadmin,
 * administrator, or instructor.
 *
 * The three are properties of the person, carried on their `users` row, and
 * separate from what they are on one site or course, which is their
 * membership's role. The superadmin is an administrator whom nobody added:
 * the row is set by hand, and the screens never remove it.
 *
 * It also gives and removes instructor access. Each is one batch: the
 * statistics event, the change, its entry in the record and, when access is
 * given, the answer to the person's waiting application. All of them apply or
 * none does.
 *
 * Access given for a request from telar.org is the claim on that request as
 * well: the entry names it, and the change applies only while no other account
 * holds it. An account holds a request while it is live, has access, and has
 * that entry.
 *
 * @version v1.6.0-beta
 */

import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { users } from "~/db/schema";
import { actorIsAdmin, adminEntry, changed, requireActor, type PersonShown } from "~/lib/admin-record.server";
import { closeWaitingAsApproved } from "~/lib/applications.server";
import type { getDb } from "~/lib/db.server";
import { personRef } from "~/lib/stat-refs";
import { statEvent } from "~/lib/stat-writes";

type Person = Pick<typeof users.$inferSelect, "admin_since" | "admin_added_by" | "deleted_at" | "suspended_at">;

/** Whether this person may use the administrator area. */
export function isAdministrator(user: Person | null | undefined): boolean {
  return user != null && user.admin_since !== null && user.admin_since !== undefined && !user.deleted_at && !user.suspended_at;
}

/** Whether this person is the administrator set by hand. */
export function isSuperadmin(user: Person | null | undefined): boolean {
  return isAdministrator(user) && user!.admin_added_by === null;
}

type Db = ReturnType<typeof getDb>;

export type AccessResult = "ok" | "already" | "not_found";

/** The accounts (`h`) that hold a request, with the entry (`e`) that says so. */
const holding = (requestRef: string): SQL => sql`FROM admin_actions e JOIN users h ON h.id = CAST(e.subject_ref AS INTEGER)
  WHERE e.action = 'access_given' AND e.subject_type = 'user' AND e.request_ref = ${requestRef}
    AND h.course_access = 1 AND h.deleted_at IS NULL`;

const heldByAnother = (requestRef: string, userId: number): SQL =>
  sql`EXISTS (SELECT 1 ${holding(requestRef)} AND h.id <> ${userId})`;

export interface RequestHolder {
  userId: number;
  login: string;
  name: string | null;
  /** The administrator who gave the access, and when. */
  by: PersonShown;
  at: string;
}

/** The account that holds a request (`telar:<request id>`), by the newest entry; null when none does. */
export async function requestHolder(db: Db, requestRef: string): Promise<RequestHolder | null> {
  const [row] = await db.all<{
    id: number; github_login: string; github_name: string | null;
    admin_id: number; admin_login: string; admin_name: string | null; admin_deleted: string | null; given_at: string;
  }>(sql`SELECT held.*, a.github_login AS admin_login, a.github_name AS admin_name, a.deleted_at AS admin_deleted
    FROM (SELECT h.id, h.github_login, h.github_name, e.administrator_id AS admin_id, e.created_at AS given_at ${holding(requestRef)} ORDER BY e.id DESC LIMIT 1) held
    JOIN users a ON a.id = held.admin_id`);
  if (!row) return null;
  const deleted = row.admin_deleted !== null;
  return {
    userId: row.id,
    login: row.github_login,
    name: row.github_name,
    by: { id: row.admin_id, name: deleted ? null : row.admin_name || row.admin_login, deleted },
    at: row.given_at,
  };
}

/**
 * The two statements every change of access starts with. The event comes first,
 * while the condition still answers for the change; the change comes second,
 * so that the entry can stand directly after it and read its `changes()`.
 */
function accessChange(db: Db, adminId: number, userId: number, give: boolean, now: string, forRequest?: string) {
  const applies = and(
    eq(users.id, userId),
    isNull(users.deleted_at),
    eq(users.course_access, !give),
    actorIsAdmin(adminId),
    forRequest === undefined ? undefined : sql`NOT ${heldByAnother(forRequest, userId)}`,
  );
  return [
    statEvent(db, give ? "access_given" : "access_removed", personRef(userId), sql`EXISTS (SELECT 1 FROM ${users} WHERE ${applies})`),
    db.update(users).set({ course_access: give, updated_at: now }).where(applies),
    adminEntry(db, {
      adminId,
      action: give ? "access_given" : "access_removed",
      subjectType: "user",
      subjectRef: String(userId),
      requestRef: forRequest,
      now,
    }),
  ] as const;
}

/** Why a change of access did not apply. */
async function whyNot(db: Db, adminId: number, userId: number): Promise<AccessResult> {
  await requireActor(db, adminId);
  const live = await db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), isNull(users.deleted_at)));
  return live.length === 0 ? "not_found" : "already";
}

/**
 * Why access for a request was not given. `already` is only for an account
 * that has access now, because the caller closes the request on it.
 */
async function whyNotFor(db: Db, adminId: number, userId: number, requestRef: string): Promise<AccessResult | "taken"> {
  await requireActor(db, adminId);
  const [person] = await db.all<{ free: number }>(sql`SELECT course_access = 1 AND NOT ${heldByAnother(requestRef, userId)} AS free
    FROM users WHERE id = ${userId} AND deleted_at IS NULL`);
  if (!person) return "not_found";
  return person.free ? "already" : "taken";
}

/**
 * Lets a person create and run courses, and answers the application they have
 * waiting. Of two administrators who give it at once, one makes the change and
 * the other gets `already`. Throws when `adminId` is not an administrator:
 * callers check that first.
 *
 * `forRequest` (`telar:<request id>`) names the request the access is for. The
 * answer is then `taken`, and nothing changes, when another account holds the
 * request; of two accounts approved for it at once, one gets access.
 */
export function giveInstructorAccess(db: Db, adminId: number, userId: number): Promise<AccessResult>;
export function giveInstructorAccess(db: Db, adminId: number, userId: number, forRequest?: string): Promise<AccessResult | "taken">;
export async function giveInstructorAccess(db: Db, adminId: number, userId: number, forRequest?: string): Promise<AccessResult | "taken"> {
  const now = new Date().toISOString();
  const [, change] = await db.batch([
    ...accessChange(db, adminId, userId, true, now, forRequest),
    // Directly after the entry, whose own insert is what changes() counts here:
    // no change of access, no answer to the application.
    closeWaitingAsApproved(db, userId, adminId, sql`changes() = 1`),
  ]);
  if (changed(change) === 1) return "ok";
  return forRequest === undefined ? whyNot(db, adminId, userId) : whyNotFor(db, adminId, userId, forRequest);
}

/**
 * Takes that access away. Courses, student sites, codes and memberships stay
 * as they are. Throws when `adminId` is not an administrator.
 */
export async function removeInstructorAccess(db: Db, adminId: number, userId: number): Promise<AccessResult> {
  const [, change] = await db.batch([...accessChange(db, adminId, userId, false, new Date().toISOString())]);
  return changed(change) === 1 ? "ok" : whyNot(db, adminId, userId);
}
