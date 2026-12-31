/**
 * The record of what administrators do, and the two changes that make
 * administrators: adding one and removing one.
 *
 * `admin_actions` is append-only: a trigger refuses deletes, and refuses every
 * update but one, the clearing of `request_ref` on an `access_given` entry
 * when the account that was given the access is deleted. An
 * entry is a statement for a `db.batch`, so a change to this database and its
 * entry apply together or not at all. A change in another service cannot share
 * that batch: it is written as `requested` before the call and as `done` or
 * `failed` after it, under one `request_ref`, and reads as one line. An
 * `access_given` entry has a `request_ref` too when the access was given for a
 * request from telar.org: it names the request, and the entry is a line of its own.
 *
 * @version v1.6.0-beta
 */

import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { admin_actions, users } from "~/db/schema";
import { getDb } from "~/lib/db.server";

export type AdminAction =
  | "application_approved"
  | "application_declined"
  | "access_given"
  | "access_removed"
  | "administrator_added"
  | "administrator_removed"
  | "account_suspended"
  | "account_restored"
  | "request_contacted"
  | "request_closed"
  | "showcase_approved"
  | "showcase_declined"
  | "showcase_taken_down"
  | "showcase_consent_named"
  | "showcase_consent_anonymous"
  | "showcase_picture_set"
  | "showcase_picture_automatic";

export type AdminSubjectType = "user" | "application" | "telar_request" | "showcase";
export type StoredOutcome = "requested" | "done" | "failed";
/** What a reader sees: a request with no answer is `unknown`. */
export type ShownOutcome = StoredOutcome | "unknown";

type Db = ReturnType<typeof getDb>;

export interface AdminEntryInput {
  adminId: number;
  action: AdminAction;
  subjectType: AdminSubjectType;
  subjectRef: string;
  outcome?: StoredOutcome;
  /**
   * Ties a `requested` entry to its `done` or `failed` answer. On an
   * `access_given` entry, the request the access was given for
   * (`telar:<request id>`).
   */
  requestRef?: string;
  /**
   * `"previous_change"` (the default) inserts only when the statement just
   * before this one in the batch changed a row; that statement must be the
   * change this entry describes, directly before it, with no other statement
   * between them. `"always"` inserts regardless, for an entry that depends on
   * no change in this database: a `requested` entry, and the `done` or
   * `failed` entry that follows a call to another service.
   */
  when?: "previous_change" | "always";
  now?: string;
}

/**
 * An entry as a statement for a batch.
 *
 * With the default `when`, it depends on `changes()` of the statement
 * immediately before it, so a change that applied no row leaves no entry, and
 * two administrators who act at once produce one change and one entry. The
 * statement before it must not be another entry, which would itself change a
 * row.
 */
export function adminEntry(db: Db, input: AdminEntryInput) {
  const values = sql`NULL, ${input.adminId}, ${input.action}, ${input.subjectType}, ${input.subjectRef}, ${input.outcome ?? "done"}, ${input.requestRef ?? null}, ${input.now ?? new Date().toISOString()}`;
  // The insert names every column in the table's order, which is why the id is NULL.
  return db
    .insert(admin_actions)
    .select(() => (input.when === "always" ? sql`SELECT ${values}` : sql`SELECT ${values} WHERE changes() = 1`));
}

/**
 * The statement that makes the entries which gave a deleted account access
 * stop naming the request from telar.org they answered. The entries stay.
 * It is not an entry and reads no `changes()`, so it goes anywhere in a batch
 * except between a change and the entry that depends on it.
 */
export function forgetRequestsOf(db: Db, userId: number) {
  return db
    .update(admin_actions)
    .set({ request_ref: null })
    .where(
      and(
        eq(admin_actions.action, "access_given"),
        eq(admin_actions.subject_type, "user"),
        eq(admin_actions.subject_ref, String(userId)),
        isNotNull(admin_actions.request_ref),
      ),
    );
}

export type AdminResult = "ok" | "not_found" | "already" | "superadmin" | "suspended";

/** Whether the person acting is an administrator at this moment, as a condition. */
export const actorIsAdmin = (id: number) =>
  sql`EXISTS (SELECT 1 FROM users a WHERE a.id = ${id} AND a.admin_since IS NOT NULL AND a.deleted_at IS NULL AND a.suspended_at IS NULL)`;

/** How many rows a statement of a batch changed. */
export function changed(result: unknown): number {
  const r = result as { meta?: { changes?: number }; rowsAffected?: number };
  return r?.meta?.changes ?? r?.rowsAffected ?? 0;
}

async function administrationOf(db: Db, userId: number) {
  const rows = await db.all<{ admin_since: string | null; admin_added_by: number | null; deleted_at: string | null; suspended_at: string | null }>(
    sql`SELECT admin_since, admin_added_by, deleted_at, suspended_at FROM users WHERE id = ${userId}`,
  );
  return rows[0] ?? null;
}

/** The message of the error for a change asked for by someone who is not an administrator. */
export const NOT_ADMINISTRATOR = "The person acting is not an administrator";

/** Throws when the person acting is not an administrator. */
export async function requireActor(db: Db, adminId: number) {
  const rows = await db.all<{ n: number }>(sql`SELECT 1 AS n WHERE ${actorIsAdmin(adminId)}`);
  if (rows.length === 0) throw new Error(NOT_ADMINISTRATOR);
}

/**
 * Makes a live account an administrator; a suspended one is refused. The
 * change names the conditions in its own WHERE, so of two administrators
 * adding the same person at once, one changes the row and writes the entry and
 * the other gets `already`. Throws when `adminId` is not an administrator:
 * callers check that first.
 */
export async function addAdministrator(db: Db, adminId: number, userId: number): Promise<AdminResult> {
  const now = new Date().toISOString();
  const [change] = await db.batch([
    db.update(users)
      .set({ admin_since: now, admin_added_by: adminId, updated_at: now })
      .where(and(eq(users.id, userId), isNull(users.deleted_at), isNull(users.admin_since), isNull(users.suspended_at), actorIsAdmin(adminId))),
    adminEntry(db, { adminId, action: "administrator_added", subjectType: "user", subjectRef: String(userId), now }),
  ]);
  if (changed(change) === 1) return "ok";
  await requireActor(db, adminId);
  const row = await administrationOf(db, userId);
  if (!row || row.deleted_at) return "not_found";
  return row.suspended_at !== null && row.admin_since === null ? "suspended" : "already";
}

/**
 * Takes the role from an administrator, the person acting included. The
 * superadmin (an administrator nobody added) is refused. Throws when `adminId`
 * is not an administrator.
 */
export async function removeAdministrator(db: Db, adminId: number, userId: number): Promise<AdminResult> {
  const now = new Date().toISOString();
  const [change] = await db.batch([
    db.update(users)
      .set({ admin_since: null, admin_added_by: null, updated_at: now })
      .where(and(eq(users.id, userId), isNull(users.deleted_at), isNotNull(users.admin_since), isNotNull(users.admin_added_by), actorIsAdmin(adminId))),
    adminEntry(db, { adminId, action: "administrator_removed", subjectType: "user", subjectRef: String(userId), now }),
  ]);
  if (changed(change) === 1) return "ok";
  await requireActor(db, adminId);
  const row = await administrationOf(db, userId);
  if (!row || row.deleted_at) return "not_found";
  if (row.admin_since !== null && row.admin_added_by === null) return "superadmin";
  return "already";
}

export interface PersonShown {
  id: number;
  /** Null for a deleted account: its old name is never shown. */
  name: string | null;
  deleted: boolean;
}

export interface AdminActionLine {
  id: number;
  action: string;
  subjectType: string;
  subjectRef: string;
  outcome: ShownOutcome;
  requestRef: string | null;
  createdAt: string;
  administrator: PersonShown;
  /** Present when the subject is a person. */
  subject: PersonShown | null;
}

interface Row {
  id: number;
  action: string;
  subject_type: string;
  subject_ref: string;
  outcome: StoredOutcome;
  answer: StoredOutcome | null;
  request_ref: string | null;
  created_at: string;
  admin_id: number;
  admin_name: string | null;
  admin_login: string | null;
  admin_deleted: string | null;
  subject_id: number | null;
  subject_name: string | null;
  subject_login: string | null;
  subject_deleted: string | null;
}

function personFromRow(id: number, name: string | null, login: string | null, deletedAt: string | null): PersonShown {
  return deletedAt ? { id, name: null, deleted: true } : { id, name: name || login || null, deleted: false };
}

/**
 * The record, newest line first. A `requested` entry and the `done` or
 * `failed` entry that answers it (same `request_ref`) are one line, at the
 * time of the request; a request with no answer reads as `unknown`, and an
 * entry whose reference no `requested` entry has is a line of its own. `before`
 * is the id of the last line already shown. A reader gets a name for the
 * administrator and, when the subject is a person, for that person; a deleted
 * account is marked deleted and carries no name.
 *
 * `person` keeps the lines about one person: the changes to their account and
 * the answers to their applications.
 */
export async function listAdminActions(
  db: Db,
  opts: { subject?: { type: AdminSubjectType; ref: string }; person?: number; before?: number; limit?: number } = {},
): Promise<AdminActionLine[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500));
  const where = [
    // an answer is part of the line of its request; without one it is its own line
    sql`NOT (a.outcome IN ('done', 'failed') AND a.request_ref IS NOT NULL
      AND EXISTS (SELECT 1 FROM admin_actions q WHERE q.request_ref = a.request_ref AND q.outcome = 'requested'))`,
  ];
  if (opts.subject) where.push(sql`a.subject_type = ${opts.subject.type} AND a.subject_ref = ${opts.subject.ref}`);
  if (opts.person !== undefined) {
    where.push(sql`((a.subject_type = 'user' AND a.subject_ref = ${String(opts.person)})
      OR (a.subject_type = 'application' AND a.subject_ref IN
        (SELECT CAST(id AS TEXT) FROM instructor_applications WHERE user_id = ${opts.person})))`);
  }
  if (opts.before !== undefined) where.push(sql`a.id < ${opts.before}`);
  const rows = await db.all<Row>(sql`
    SELECT a.id, a.action, a.subject_type, a.subject_ref, a.outcome, a.request_ref, a.created_at,
      (SELECT r.outcome FROM admin_actions r WHERE a.outcome = 'requested' AND r.request_ref = a.request_ref
        AND r.outcome IN ('done', 'failed') ORDER BY r.id DESC LIMIT 1) AS answer,
      u.id AS admin_id, u.github_name AS admin_name, u.github_login AS admin_login, u.deleted_at AS admin_deleted,
      s.id AS subject_id, s.github_name AS subject_name, s.github_login AS subject_login, s.deleted_at AS subject_deleted
    FROM admin_actions a
    JOIN users u ON u.id = a.administrator_id
    LEFT JOIN users s ON a.subject_type = 'user' AND s.id = CAST(a.subject_ref AS INTEGER)
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY a.id DESC LIMIT ${limit}`);
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    subjectType: r.subject_type,
    subjectRef: r.subject_ref,
    outcome: r.outcome === "requested" ? (r.answer ?? "unknown") : r.outcome,
    requestRef: r.request_ref,
    createdAt: r.created_at,
    administrator: personFromRow(r.admin_id, r.admin_name, r.admin_login, r.admin_deleted),
    subject: r.subject_type === "user" && r.subject_id !== null
      ? personFromRow(r.subject_id, r.subject_name, r.subject_login, r.subject_deleted)
      : r.subject_type === "user" ? { id: Number(r.subject_ref), name: null, deleted: true } : null,
  }));
}
