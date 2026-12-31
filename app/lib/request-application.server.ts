/**
 * The reader of instructor applications made in the Compositor: the rows of
 * the list, one application shaped for its page, and what its buttons do.
 *
 * Everything the applicant wrote is passed on as they wrote it, and the page
 * shows it as text. The applicant's sites and last edit are read by the
 * expressions the People page uses, so both pages give one number. The
 * administrator who answered is named by username or name; a deleted account
 * is marked deleted and carries no name. The mail link is made here, in the
 * language the applicant applied in.
 *
 * @version v1.6.0-beta
 */

import { and, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { instructor_applications, users } from "~/db/schema";
import { decideApplication } from "~/lib/applications.server";
import { requireActor } from "~/lib/admin-record.server";
import { agoLabel, dateLabel } from "~/lib/admin-dates";
import { readPersonFigures } from "~/lib/admin-lists.server";
import { mailLink } from "~/lib/mail-link";
import { mailSubject } from "~/lib/mail-subject";
import { normalizeNote } from "~/lib/note-limit";
import type { Answer, Db, ListAfter, RequestEnv, RequestRow, RequestSourceReader, RequestStatus, RequestTab } from "~/lib/requests.server";
import type {
  ApplicationActionData,
  ApplicationViewData,
  DecisionView,
  AnsweredBy,
} from "~/components/features/admin/ApplicationView";

/** The longest first line the list carries, in characters. */
const TITLE_LIMIT = 200;

/** The first non-empty line of a text, cut to a length a list row can hold. */
export function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const chars = Array.from(line.trim());
  return chars.length > TITLE_LIMIT ? `${chars.slice(0, TITLE_LIMIT).join("")}…` : chars.join("");
}

const isId = (id: string): boolean => /^[0-9]{1,15}$/.test(id);

/** Who an account is, by name or username; a deleted account is marked and has no name. */
async function personShown(db: Db, userId: number): Promise<AnsweredBy> {
  const rows: Array<{ name: string | null; login: string; deleted_at: string | null }> = await db
    .select({ name: users.github_name, login: users.github_login, deleted_at: users.deleted_at })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const row = rows[0];
  if (!row || row.deleted_at) return { name: null, deleted: true };
  return { name: row.name?.trim() || row.login, deleted: false };
}

function decisionOf(
  a: typeof instructor_applications.$inferSelect,
  by: AnsweredBy | null,
  locale: string,
): DecisionView | null {
  if (a.status === "waiting") return null;
  return { status: a.status, by, at: dateLabel(a.decided_at, locale), note: a.note };
}

async function list(
  db: Db,
  __env: RequestEnv,
  tab: RequestTab,
  after: ListAfter | null,
  limit: number,
): Promise<{ rows: RequestRow[] }> {
  // An application made here has no contacted state.
  if (tab === "contacted") return { rows: [] };
  const t = instructor_applications;
  const conditions: SQL[] = [
    tab === "waiting" ? eq(t.status, "waiting") : inArray(t.status, ["approved", "declined", "withdrawn"]),
  ];
  if (after) {
    const date = after.sameDate
      ? after.id === null
        ? sql`${t.created_at} <= ${after.receivedAt}`
        : or(lt(t.created_at, after.receivedAt), and(eq(t.created_at, after.receivedAt), lt(t.id, Number(after.id))))
      : lt(t.created_at, after.receivedAt);
    conditions.push(date as SQL);
  }
  const found: Array<{ id: number; plan: string; login: string; createdAt: string; status: RequestStatus }> = await db
    .select({ id: t.id, plan: t.plan, login: users.github_login, createdAt: t.created_at, status: t.status })
    .from(t)
    .innerJoin(users, eq(users.id, t.user_id))
    .where(and(...conditions))
    .orderBy(desc(t.created_at), desc(t.id))
    .limit(limit);
  return {
    rows: found.map((a) => ({
      source: "application" as const,
      id: String(a.id),
      title: firstLine(a.plan),
      from: a.login,
      receivedAt: a.createdAt,
      status: a.status,
    })),
  };
}

async function countWaiting(db: Db): Promise<number> {
  const rows: Array<{ n: number }> = await db.all(
    sql`SELECT count(*) AS n FROM instructor_applications a JOIN users u ON u.id = a.user_id WHERE a.status = 'waiting'`,
  );
  return rows[0]?.n ?? 0;
}

async function read(
  db: Db,
  __env: RequestEnv,
  id: string,
  fmt: { locale: string; now: Date },
): Promise<ApplicationViewData | null> {
  const found = await db.select().from(instructor_applications).where(eq(instructor_applications.id, Number(id))).limit(1);
  const a: typeof instructor_applications.$inferSelect | undefined = found[0];
  if (!a) return null;
  const person = (await db.select().from(users).where(eq(users.id, a.user_id)).limit(1))[0];
  if (!person || person.deleted_at) return null;

  const figures = await readPersonFigures(db, person.id);
  const by = a.decided_by != null ? await personShown(db, a.decided_by) : null;
  return {
    status: a.status,
    name: a.name,
    email: a.email,
    institution: a.institution,
    starts: a.starts,
    plan: a.plan,
    received: agoLabel(a.created_at, fmt.locale, fmt.now),
    mail: mailLink(a.email, mailSubject(a.language)),
    account: {
      userId: person.id,
      login: person.github_login,
      joined: dateLabel(person.created_at, fmt.locale),
      sites: figures.sites,
      lastEdited: dateLabel(figures.lastEdited, fmt.locale),
      suspended: person.suspended_at !== null,
    },
    decision: decisionOf(a, by, fmt.locale),
  };
}

async function act(
  db: Db,
  _env: RequestEnv,
  input: { id: string; adminId: number; form: FormData; fmt: { locale: string; now: Date } },
): Promise<Answer> {
  const intent = input.form.get("intent");
  if (intent !== "approve" && intent !== "decline") throw new Response("Not Found", { status: 404 });
  const typed = String(input.form.get("note") ?? "");
  const result = await decideApplication(db, {
    adminId: input.adminId,
    id: Number(input.id),
    decision: intent === "approve" ? "approved" : "declined",
    note: normalizeNote(typed),
  });

  if (result.ok) return { redirect: `/admin/review/application/${input.id}` };
  const kept = normalizeNote(typed);
  if (result.reason === "note_required" || result.reason === "note_too_long") {
    return { data: { error: result.reason, note: kept } satisfies ApplicationActionData };
  }
  if (result.reason === "not_found" || result.reason === "invalid_decision") {
    return { data: { error: "gone", note: kept } satisfies ApplicationActionData };
  }
  // Another administrator answered first, or the applicant withdrew it.
  const current = (await db.select().from(instructor_applications).where(eq(instructor_applications.id, Number(input.id))).limit(1))[0];
  const by = current?.decided_by != null ? await personShown(db, current.decided_by) : null;
  const decision: DecisionView =
    current && current.status !== "waiting"
      ? { status: current.status, by, at: dateLabel(current.decided_at, input.fmt.locale), note: current.note }
      : { status: "withdrawn", by: null, at: null, note: null };
  // After the reads, so that nobody removed meanwhile is given the answer.
  await requireActor(db, input.adminId);
  return { data: { error: "already", decision, note: kept } satisfies ApplicationActionData };
}

export const applicationReader: RequestSourceReader = {
  source: "application",
  isId,
  list,
  countWaiting,
  read,
  act,
};

