/**
 * Applications for instructor access: what a person sends, how it is checked
 * and stored, and the notice the team receives.
 *
 * A person holds at most one waiting application. The partial unique index on
 * `instructor_applications` is what enforces it, so two tabs submitting at
 * once leave one row and the second submission is told that one is waiting,
 * rather than failing. A person who already has instructor access is not
 * given a waiting application at all: the insert is conditional on the
 * account's `course_access` flag in the same statement, so access given a
 * moment earlier is not missed.
 *
 * The email and the description of the plan are for the people who answer the
 * application and nowhere else. The notice carries the name, the institution
 * and a link, and neither value is ever written to a log line or a URL.
 *
 * @version v1.6.0-beta
 */

import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { instructor_applications, users } from "~/db/schema";
import { actorIsAdmin, adminEntry, requireActor } from "~/lib/admin-record.server";
import { OVERLOADED, isD1Overload } from "~/lib/d1-overload";
import { LIMITS } from "~/lib/application-limits";
import { NOTE_LIMIT, noteChars, normalizeNote } from "~/lib/note-limit";
import { postNotice } from "~/lib/slack.server";
import { statEvent } from "~/lib/stat-writes";

// biome-ignore lint/suspicious/noExplicitAny: drizzle DB type is route-scoped
type Db = any;

export interface ApplicationInput {
  name: string;
  email: string;
  institution: string;
  plan: string;
  starts: string;
  /** The interface language the person applied in. */
  language: string;
}

export type FieldName = keyof typeof LIMITS;
export type FieldError = "required" | "invalid" | "too_long";
export type ApplicationErrors = Partial<Record<FieldName, FieldError>>;

export type SubmitOutcome =
  /** `repeat` is set when the person's last application was sent in the last day and withdrawn: it is stored, and the team is not told again. */
  | { ok: true; id: number; repeat: boolean }
  | { ok: false; errors: ApplicationErrors }
  | { ok: false; reason: "already_waiting" | "has_access" };

export type ApplicationRow = typeof instructor_applications.$inferSelect;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Length in characters as a person counts them: code points, not UTF-16 units. */
const chars = (text: string): number => Array.from(text).length;

/** Trim every field, so that a value is compared and stored as it reads. */
function tidy(input: ApplicationInput): ApplicationInput {
  return {
    name: input.name.trim(),
    email: input.email.trim(),
    institution: input.institution.trim(),
    plan: input.plan.trim(),
    starts: input.starts.trim(),
    language: input.language === "es" ? "es" : "en",
  };
}

/** The problems with an application, by field. Empty when there are none. */
export function validateApplication(input: ApplicationInput): ApplicationErrors {
  const v = tidy(input);
  const errors: ApplicationErrors = {};
  if (!v.name) errors.name = "required";
  else if (chars(v.name) > LIMITS.name) errors.name = "too_long";
  if (!v.email) errors.email = "required";
  else if (chars(v.email) > LIMITS.email) errors.email = "too_long";
  else if (!EMAIL_SHAPE.test(v.email)) errors.email = "invalid";
  if (chars(v.institution) > LIMITS.institution) errors.institution = "too_long";
  if (!v.plan) errors.plan = "required";
  else if (chars(v.plan) > LIMITS.plan) errors.plan = "too_long";
  if (chars(v.starts) > LIMITS.starts) errors.starts = "too_long";
  return errors;
}

/** A unique-index refusal, whether the driver wraps it or not. */
function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if (/UNIQUE constraint failed/i.test(e.message)) return true;
  }
  return false;
}

/** How long after sending an application a withdrawal still counts as the same application sent again. */
const REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Store a new waiting application for `userId`.
 *
 * Validation comes first and costs no query. The insert then names the account
 * in its own `SELECT`, so it writes nothing for a person who holds access or
 * whose account is gone; a second waiting row is refused by the unique index.
 */
export async function submitApplication(
  db: Db,
  userId: number,
  input: ApplicationInput,
): Promise<SubmitOutcome> {
  const errors = validateApplication(input);
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const v = tidy(input);
  const now = new Date().toISOString();
  const sinceDay = new Date(Date.now() - REPEAT_WINDOW_MS).toISOString();
  try {
    // Only the last one: after an answer, a new application is news again.
    const [last]: Array<{ status: string; created_at: string }> = await db.all(sql`
      SELECT status, created_at FROM instructor_applications
      WHERE user_id = ${userId} ORDER BY id DESC LIMIT 1
    `);
    const repeat = last?.status === "withdrawn" && last.created_at > sinceDay;
    const rows: Array<{ id: number }> = await db.all(sql`
      INSERT INTO instructor_applications
        (user_id, name, email, institution, plan, starts, language, status, created_at)
      SELECT id, ${v.name}, ${v.email}, ${v.institution || null}, ${v.plan},
             ${v.starts || null}, ${v.language}, 'waiting', ${now}
      FROM users
      WHERE id = ${userId} AND course_access = 0 AND deleted_at IS NULL
      RETURNING id
    `);
    if (rows.length === 0) return { ok: false, reason: "has_access" };
    return { ok: true, id: rows[0].id, repeat };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, reason: "already_waiting" };
    // The driver's error holds every bound value, the email and the plan
    // among them, and a thrown error reaches the log. Nothing of it is kept
    // but whether the database was overloaded, which the load report counts.
    throw new Error(isD1Overload(err) ? OVERLOADED : "The application could not be stored");
  }
}

/** Withdraw the person's waiting application. False when none was waiting. */
export async function withdrawApplication(db: Db, userId: number): Promise<boolean> {
  const rows = await db
    .update(instructor_applications)
    .set({ status: "withdrawn" })
    .where(
      and(
        eq(instructor_applications.user_id, userId),
        eq(instructor_applications.status, "waiting"),
      ),
    )
    .returning({ id: instructor_applications.id });
  return rows.length > 0;
}

/** The person's most recent application, whatever its state, or null. */
export function latestApplicationQuery(db: Db, userId: number) {
  return db
    .select()
    .from(instructor_applications)
    .where(eq(instructor_applications.user_id, userId))
    .orderBy(desc(instructor_applications.id))
    .limit(1);
}

export async function latestApplication(
  db: Db,
  userId: number,
): Promise<ApplicationRow | null> {
  const rows = await latestApplicationQuery(db, userId);
  return rows[0] ?? null;
}

/**
 * The statement that closes a person's waiting application as approved, for
 * the batch of any route that gives access: giving access directly answers an
 * application the person has open. It changes nothing when none is waiting.
 * `when` is a further condition, for a batch whose change may not apply.
 */
export function closeWaitingAsApproved(db: Db, userId: number, adminId: number, when?: SQL) {
  return db
    .update(instructor_applications)
    .set({
      status: "approved",
      decided_by: adminId,
      decided_at: new Date().toISOString(),
    })
    .where(
      and(
        eq(instructor_applications.user_id, userId),
        eq(instructor_applications.status, "waiting"),
        when,
      ),
    );
}

export type DecideOutcome =
  | { ok: true }
  | { ok: false; reason: "note_required" | "note_too_long" | "invalid_decision" | "not_found" }
  | { ok: false; reason: "not_waiting"; status: ApplicationRow["status"]; decidedBy?: number };

/** Why an application can no longer be answered, or null while it waits. */
async function whyNotWaiting(db: Db, id: number): Promise<Extract<DecideOutcome, { ok: false }> | null> {
  const row = (await db.select().from(instructor_applications).where(eq(instructor_applications.id, id)))[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status === "waiting") return null;
  return {
    ok: false,
    reason: "not_waiting",
    status: row.status,
    ...(row.decided_by != null ? { decidedBy: row.decided_by } : {}),
  };
}

/**
 * An administrator answers a waiting application.
 *
 * One batch: the change to the application, with its conditions in its own
 * WHERE (it is waiting, its person has a live account, the person acting is an
 * administrator); the entry in the record, which is written only if that
 * change applied a row; and, on approval, the person's `course_access`, which
 * is written only if that entry was. An approval that gives access to someone
 * without it also leaves one `access_given` event, ahead of the change, while
 * the application still waits and the person still has no access. Of two
 * administrators answering at once, one applies and the other changes nothing,
 * access included, and is told who answered and what. An application whose
 * person was deleted is gone with the account, so it answers `not_found` and
 * leaves no entry.
 *
 * A decline needs a note; an approval may carry one. Throws when `adminId` is
 * not an administrator: callers check that first.
 */
export async function decideApplication(
  db: Db,
  input: { adminId: number; id: number; decision: "approved" | "declined"; note?: string | null },
): Promise<DecideOutcome> {
  if (input.decision !== "approved" && input.decision !== "declined") {
    return { ok: false, reason: "invalid_decision" };
  }
  const note = normalizeNote(input.note ?? "").trim();
  const noteProblem =
    input.decision === "declined" && !note ? "note_required" : noteChars(note) > NOTE_LIMIT ? "note_too_long" : null;
  // An application already answered says so first: a better note changes nothing.
  if (noteProblem) {
    await requireActor(db, input.adminId);
    return (await whyNotWaiting(db, input.id)) ?? { ok: false, reason: noteProblem };
  }

  const now = new Date().toISOString();
  const person = sql`(SELECT user_id FROM instructor_applications WHERE id = ${input.id})`;
  const applies = and(
    eq(instructor_applications.id, input.id),
    eq(instructor_applications.status, "waiting"),
    sql`EXISTS (SELECT 1 FROM users p WHERE p.id = instructor_applications.user_id AND p.deleted_at IS NULL)`,
    actorIsAdmin(input.adminId),
  );
  const statements = [
    db
      .update(instructor_applications)
      .set({ status: input.decision, note: note || null, decided_by: input.adminId, decided_at: now })
      .where(applies),
    adminEntry(db, {
      adminId: input.adminId,
      action: input.decision === "approved" ? "application_approved" : "application_declined",
      subjectType: "application",
      subjectRef: String(input.id),
      now,
    }),
  ];
  if (input.decision === "approved") {
    // After the entry, so that changes() is the entry's: one only if the
    // application's change applied.
    statements.push(
      db
        .update(users)
        .set({ course_access: true, updated_at: now })
        .where(and(eq(users.id, person), isNull(users.deleted_at), sql`changes() = 1`)),
    );
  }
  const event = statEvent(
    db,
    "access_given",
    sql`(SELECT 'u' || user_id FROM instructor_applications WHERE id = ${input.id})`,
    sql`EXISTS (SELECT 1 FROM ${instructor_applications} WHERE ${applies})
      AND EXISTS (SELECT 1 FROM users WHERE id = ${person} AND course_access = 0)`,
  );
  const approves = input.decision === "approved";
  let change: unknown;
  try {
    const results = await db.batch(approves ? [event, ...statements] : statements);
    change = results[approves ? 1 : 0];
  } catch (err) {
    // The driver's error holds the bound values, the note among them.
    throw new Error(isD1Overload(err) ? OVERLOADED : "The decision could not be stored");
  }
  const applied = (change as { meta?: { changes?: number }; rowsAffected?: number }).meta?.changes
    ?? (change as { rowsAffected?: number }).rowsAffected ?? 0;
  if (applied === 1) return { ok: true };

  await requireActor(db, input.adminId);
  // Still waiting, and not changed: its person is gone.
  return (await whyNotWaiting(db, input.id)) ?? { ok: false, reason: "not_found" };
}

/**
 * Whether an administrator removed this person's access after `since`. Read
 * from the record, for the card of a person whose last application was
 * declined: access given directly and then removed leaves the old refusal
 * out of date.
 */
export async function accessRemovedSince(db: Db, userId: number, since: string): Promise<boolean> {
  const rows = await db.all(sql`
    SELECT 1 AS n FROM admin_actions
    WHERE action = 'access_removed' AND subject_type = 'user'
      AND subject_ref = ${String(userId)} AND created_at > ${since}
    LIMIT 1`);
  return rows.length > 0;
}

/** The statement that deletes every application of a deleted account. */
export function deleteApplicationsOf(db: Db, userId: number) {
  return db
    .delete(instructor_applications)
    .where(eq(instructor_applications.user_id, userId));
}

/** Slack reads these three characters as markup. */
function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** One line of plain text: no line breaks to start a second paragraph of markup. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The text of the notice for a new application: the name, the institution
 * when given, and a link. The link is left out when the address of the
 * Compositor is not configured.
 */
export function applicationNotice(
  application: { id: number; name: string; institution?: string | null },
  compositorUrl?: string,
): string {
  const name = escapeSlack(oneLine(application.name));
  const institution = application.institution
    ? escapeSlack(oneLine(application.institution))
    : "";
  let text = `New application for instructor access from ${name}`;
  if (institution) text += `, ${institution}`;
  text += ".";
  if (compositorUrl) {
    text += `\n${compositorUrl.replace(/\/+$/, "")}/r/application/${application.id}`;
  }
  return text;
}

/** Tell the team about an application. Never throws, and never waits for Slack's refusal to matter. */
export function announceApplication(
  env: Pick<Env, "SLACK_WEBHOOK_URL" | "COMPOSITOR_URL">,
  application: { id: number; name: string; institution?: string | null },
): Promise<boolean> {
  return postNotice(env, applicationNotice(application, env.COMPOSITOR_URL));
}
