/**
 * The reader of requests for instructor access sent from the form on
 * telar.org. They stay in the showcase service's database.
 *
 * A request names no account, only the GitHub username its author typed, and
 * anyone can type any username into a public form. The page therefore shows
 * the account an administrator looks up (`?account=`), or the live one with
 * the username that was given, and approving takes the id and the username of
 * the account the page showed: one that no longer has that username is refused.
 *
 * Approving reads the request once more, so that access is not given for one
 * another administrator has answered since, gives the account access, and
 * then closes the request with the state the page showed. A request gives
 * access to one account: the entry of the access names the request, and a
 * second account is refused while the first has access. Access and the closing
 * are in two databases. Once access is given the answer is always the address
 * that names the account (`?approved=`), and the page is made from what is true
 * when it is read: the account the record names, at any address, or without one
 * the account the address names, which had access before; and the request's own
 * state.
 *
 * @version v1.6.0-beta
 */

import { sql } from "drizzle-orm";
import { agoLabel, dateLabel } from "~/lib/admin-dates";
import { readPersonFigures } from "~/lib/admin-lists.server";
import { requireActor, type AdminAction } from "~/lib/admin-record.server";
import { mailLink } from "~/lib/mail-link";
import { mailSubject } from "~/lib/mail-subject";
import { firstLine } from "~/lib/request-application.server";
import { giveInstructorAccess, requestHolder, type RequestHolder } from "~/lib/roles.server";
import {
  callShowcase, hasShowcase, isServiceId, listShowcase, pageOf, whoAnswered, withRecord, type TeachingRow,
} from "~/lib/showcase.server";
import type {
  Answer, Db, ListAfter, ReadInput, RequestEnv, RequestRow, RequestSourceReader, RequestStatus, RequestTab,
} from "~/lib/requests.server";
import type { AccountLookup, TelarActionData, TelarPageData } from "~/components/features/admin/TelarRequestView";

const STATUS: Record<TeachingRow["status"], RequestStatus> = { pending: "waiting", contacted: "contacted", closed: "closed" };
/** The state of the requests on each tab. */
const TAB_STATE: Record<RequestTab, TeachingRow["status"]> = { waiting: "pending", contacted: "contacted", answered: "closed" };
const LEADS_TO: Partial<Record<AdminAction, string>> = { request_contacted: "contacted", request_closed: "closed" };

/** The username in what someone typed as theirs: bare, after an @, or in a github.com address. Null for anything else. */
export function githubUsername(typed: string | null): string | null {
  const text = (typed ?? "").trim();
  const address = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#]*)/i.exec(text);
  const username = (address ? address[1] : text).replace(/^@/, "");
  return /^[A-Za-z0-9_-]{1,100}$/.test(username) ? username : null;
}

type LiveAccount = { id: number; github_login: string; github_name: string | null; course_access: number; created_at: string | null; suspended_at: string | null };

/** The live accounts with this username, ignoring case; two are enough to know that it is not one. */
const accountsNamed = (db: Db, username: string): Promise<LiveAccount[]> =>
  db.all(sql`SELECT id, github_login, github_name, course_access, created_at, suspended_at FROM users
    WHERE lower(github_login) = lower(${username}) AND deleted_at IS NULL ORDER BY id LIMIT 2`);

/** Whether the live account with this id has this username, ignoring case. */
const hasUsername = async (db: Db, id: number, username: string): Promise<boolean> =>
  (await db.all(sql`SELECT 1 FROM users WHERE id = ${id} AND lower(github_login) = lower(${username}) AND deleted_at IS NULL`)).length > 0;

/** Name and username together: usernames can look alike. */
const labelled = (a: Pick<LiveAccount, "github_login" | "github_name">): string => (a.github_name?.trim() ? `${a.github_name.trim()} (@${a.github_login})` : `@${a.github_login}`);

/** The account the page shows: the one looked up, or without a lookup the one whose username was given. */
async function lookUpAccount(db: Db, asked: string, given: string | null, locale: string): Promise<AccountLookup> {
  const theirs = githubUsername(given);
  const wanted = asked ? githubUsername(asked) : theirs;
  const found = wanted ? await accountsNamed(db, wanted) : [];
  const nothing = { username: asked || theirs || "", account: null, theirs: false };
  if (found.length > 1) return { ...nothing, result: "ambiguous" };
  if (found.length === 0) return { ...nothing, result: asked ? "no_account" : given ? "no_match" : "none_given" };
  const [account] = found;
  const figures = await readPersonFigures(db, account.id);
  return {
    username: account.github_login,
    result: "found",
    theirs: account.github_login.toLowerCase() === theirs?.toLowerCase(),
    account: {
      userId: account.id,
      login: account.github_login,
      name: account.github_name,
      joined: dateLabel(account.created_at, locale),
      sites: figures.sites,
      lastEdited: dateLabel(figures.lastEdited, locale),
      hasAccess: Boolean(account.course_access),
      suspended: account.suspended_at !== null,
    },
  };
}

/** An account's id as a form or an address carries it; null for anything else. */
const accountId = (value: unknown): number | null => (/^[0-9]{1,15}$/.test(String(value ?? "")) ? Number(value) : null);

/** The account an address names as approved; null when it has no access, or is gone. */
async function approvedAccount(db: Db, value: string | null): Promise<TelarPageData["approved"]> {
  const id = accountId(value);
  if (id === null) return null;
  const rows: LiveAccount[] = await db.all(
    sql`SELECT id, github_login, github_name FROM users WHERE id = ${id} AND course_access = 1 AND deleted_at IS NULL`,
  );
  return rows[0] ? { userId: rows[0].id, name: labelled(rows[0]) } : null;
}

/** The request as the entry of the access given for it names it. */
const requestRef = (id: string): string => `telar:${id}`;

const holderShown = (h: RequestHolder) => ({ userId: h.userId, name: labelled({ github_login: h.login, github_name: h.name }) });

/**
 * The account the newest entry of access given for this request names, when
 * nobody holds the request any more: its name, or null for an account that was
 * deleted. Null when access was never given for it.
 */
async function formerAccount(db: Db, ref: string): Promise<{ name: string | null } | null> {
  const rows: Array<{ github_login: string; github_name: string | null; deleted_at: string | null }> = await db.all(
    sql`SELECT u.github_login, u.github_name, u.deleted_at FROM admin_actions e LEFT JOIN users u ON u.id = CAST(e.subject_ref AS INTEGER)
      WHERE e.action = 'access_given' AND e.subject_type = 'user' AND e.request_ref = ${ref} ORDER BY e.id DESC LIMIT 1`,
  );
  const [row] = rows;
  if (!row) return null;
  return { name: row.deleted_at === null && row.github_login ? labelled(row) : null };
}

async function list(
  _db: Db,
  env: RequestEnv,
  tab: RequestTab,
  after: ListAfter | null,
  limit: number,
): Promise<{ rows: RequestRow[]; unavailable?: boolean }> {
  const found = await listShowcase(env, tab);
  if (!found.ok || !Array.isArray(found.value?.teaching)) return { rows: [], unavailable: true };
  // The tab holds the requests in its own state; a service that answers more is not trusted to have filtered.
  const rows = found.value.teaching
    .filter((r) => r.status === TAB_STATE[tab])
    .map((r) => ({
    source: "telar" as const,
    id: r.id,
    title: firstLine(r.course),
    from: r.name,
    receivedAt: r.created_at,
    status: STATUS[r.status],
  }));
  return { rows: pageOf(rows, after, limit) };
}

async function countWaiting(_db: Db, env: RequestEnv): Promise<number | null> {
  const found = await listShowcase(env, "waiting");
  return found.ok ? found.value.teaching.length : null;
}

async function countContacted(_db: Db, env: RequestEnv): Promise<number | null> {
  const found = await listShowcase(env, "contacted");
  return found.ok && Array.isArray(found.value?.teaching) ? found.value.teaching.filter((r) => r.status === "contacted").length : null;
}

const whoAnsweredRequest = (db: Db, id: string, state: string) =>
  whoAnswered(db, { type: "telar_request", ref: id }, state, LEADS_TO);

async function read(db: Db, env: RequestEnv, id: string, { locale, now, adminId, query }: ReadInput): Promise<TelarPageData | null> {
  const [found, holder, named] = await Promise.all([
    callShowcase(env, (service) => service.teaching(id)),
    requestHolder(db, requestRef(id)),
    approvedAccount(db, query.get("approved")),
  ]);
  const approved = holder ? holderShown(holder) : named;
  if (!found.ok) return { unavailable: true, approved };
  const r = found.value;
  if (!r) return approved && { gone: true, approved };
  const asked = (query.get("account") ?? "").trim().slice(0, 200);
  const [lookup, answer, former] = await Promise.all([
    r.status === "closed" || approved ? null : lookUpAccount(db, asked, r.github, locale),
    r.status === "pending" ? null : whoAnsweredRequest(db, id, r.status),
    r.status === "closed" && !approved ? formerAccount(db, requestRef(id)) : null,
  ]);
  return {
    status: r.status,
    name: r.name,
    email: r.email,
    institution: r.institution,
    github: r.github,
    course: r.course,
    received: agoLabel(r.created_at, locale, now),
    mail: mailLink(r.email, mailSubject(r.language)),
    approved,
    former: former && { ...former, username: githubUsername(r.github) },
    lookup,
    answer: answer && { by: answer.by, at: dateLabel(answer.at, locale), closedFirst: answer.adminId !== adminId && !(holder && holder.at <= answer.at) },
  };
}

type OpenState = "pending" | "contacted";
const isOpenState = (value: unknown): value is OpenState => value === "pending" || value === "contacted";

const says = (data: TelarActionData): Answer => ({ data });

/** What the page says of a request that is no longer in the state it showed. */
async function tooLate(db: Db, { id, adminId }: Pick<Target, "id" | "adminId">, state: string): Promise<Answer> {
  const answer = await whoAnsweredRequest(db, id, state);
  // Last, so that nobody who stopped being an administrator meanwhile gets a name.
  await requireActor(db, adminId);
  return says({ error: "already", state, by: answer?.by ?? null });
}

/** The answer that names the account that holds the request, when that is not `userId`. */
async function takenBy(db: Db, { id, adminId }: Target, userId: number): Promise<Answer | null> {
  const holder = await requestHolder(db, requestRef(id));
  if (!holder || holder.userId === userId) return null;
  await requireActor(db, adminId);
  return says({ error: "taken", name: holderShown(holder).name, by: { name: holder.by.name, deleted: holder.by.deleted } });
}

type Target = { id: string; adminId: number; from: OpenState };

const setStatus = (db: Db, env: RequestEnv, { id, adminId, from }: Target, status: "contacted" | "closed") =>
  withRecord(
    db,
    { adminId, action: status === "closed" ? "request_closed" : "request_contacted", subjectType: "telar_request", subjectRef: id },
    () => callShowcase(env, (service) => service.setTeachingStatus(id, status, from)),
  );

async function answerRequest(db: Db, env: RequestEnv, target: Target, status: "contacted" | "closed"): Promise<Answer> {
  const result = await setStatus(db, env, target, status);
  if (!result.ok) return says({ error: "unknown" });
  if (result.value.ok) return says({ done: status });
  if (result.value.reason === "already") return tooLate(db, target, result.value.status ?? "closed");
  return says({ error: result.value.reason === "not_found" ? "gone" : "unknown" });
}

/** The state the request has now, when it is open; otherwise the answer that says why nothing can be done. */
async function openStateNow(db: Db, env: RequestEnv, target: Pick<Target, "id" | "adminId">): Promise<OpenState | Answer> {
  const now = await callShowcase(env, (service) => service.teaching(target.id));
  if (!now.ok) return says({ error: "not_read" });
  if (!now.value) return says({ error: "gone" });
  return isOpenState(now.value.status) ? now.value.status : tooLate(db, target, now.value.status);
}

async function approveAccount(db: Db, env: RequestEnv, target: Target, userId: number, username: string): Promise<Answer> {
  const page = `/admin/review/telar/${encodeURIComponent(target.id)}`;
  // First, so that a page left open names the account even once the request is closed.
  const taken = await takenBy(db, target, userId);
  if (taken) return taken;
  if (!(await hasUsername(db, userId, username))) return says({ error: "account_changed", username });
  const now = await openStateNow(db, env, target);
  if (typeof now !== "string") return now;
  if (now !== target.from) return tooLate(db, target, now);
  const given = await giveInstructorAccess(db, target.adminId, userId, requestRef(target.id));
  if (given === "not_found") return says({ error: "account_changed", username });
  // Without a holder any more, the page is read again and offers the account as before.
  if (given === "taken") return (await takenBy(db, target, userId)) ?? { redirect: `${page}?account=${encodeURIComponent(username)}` };
  // Access is given from here on, so whatever becomes of the closing, the answer is the page that says so.
  await setStatus(db, env, target, "closed").catch(() => {
    console.error("[review] a request could not be closed after access was given");
  });
  return { redirect: `${page}?approved=${userId}` };
}

async function act(
  db: Db,
  env: RequestEnv,
  { id, adminId, form }: { id: string; adminId: number; form: FormData },
): Promise<Answer> {
  const intent = form.get("intent");
  let from: unknown = form.get("from");
  // A page that could not read the request sends no state, and only to close it.
  if (intent === "close" && from === "") {
    const now = await openStateNow(db, env, { id, adminId });
    if (typeof now !== "string") return now;
    from = now;
  }
  if (isOpenState(from)) {
    const target = { id, adminId, from };
    const userId = accountId(form.get("userId"));
    if (intent === "contacted") return answerRequest(db, env, target, "contacted");
    if (intent === "close") return answerRequest(db, env, target, "closed");
    if (intent === "approve" && userId !== null) return approveAccount(db, env, target, userId, String(form.get("username") ?? ""));
  }
  throw new Response("Not Found", { status: 404 });
}

export const telarReader: RequestSourceReader = {
  source: "telar",
  present: hasShowcase,
  isId: isServiceId,
  list,
  countWaiting,
  countContacted,
  read,
  act,
};
