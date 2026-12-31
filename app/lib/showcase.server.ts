/**
 * The way to the showcase service, which holds the requests and the projects
 * sent from the forms on telar.org, and the rules both of its readers share.
 *
 * The service is another Worker, reached through the `SHOWCASE` binding. The
 * caller has checked that the person is an administrator before any call. No
 * call throws: it gives the service's answer, `absent` without the binding,
 * or `unavailable` when the service fails or has not answered within the
 * limit: 3 seconds, or longer for a call that names its own. What the service
 * holds is text written by strangers, so it is never logged and never put in
 * the record.
 *
 * A change in the service cannot share a batch with its entry in the record,
 * so the record gets `requested` before the call, and after it `done` when the
 * service made the change or `failed` when it was refused. A call with no
 * answer gets nothing more, and its line reads as "result not known": the
 * service may have made the change.
 *
 * @version v1.6.0-beta
 */

import { adminEntry, listAdminActions, requireActor, type AdminAction, type AdminSubjectType } from "~/lib/admin-record.server";
import type { Db, ListAfter, RequestEnv, RequestRow } from "~/lib/requests.server";
import type { AnsweredBy } from "~/components/features/admin/ApplicationView";

export type Consent = "named" | "anonymous" | "contact_first" | "no";

/** A project sent to the showcase, as the service gives it. */
export interface ShowcaseRow {
  id: string;
  created_at: string;
  name: string;
  email: string;
  title: string;
  url: string;
  description: string;
  language: string | null;
  language_other: string | null;
  context: string;
  context_detail: string | null;
  authorship: string | null;
  method: string | null;
  feedback: string | null;
  consent: Consent;
  status: "pending" | "approved" | "rejected";
  reviewed_at: string | null;
  telar_version: string | null;
  image_url: string | null;
  image_locked: number;
}

/** A request to teach with Telar, as the service gives it. */
export interface TeachingRow {
  id: string;
  created_at: string;
  name: string;
  email: string;
  github: string | null;
  institution: string | null;
  course: string;
  language: string;
  status: "pending" | "contacted" | "closed";
}

export type ServiceResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "no_permission" | "bad_address" | "already"; status?: string };

type ServiceTab = "waiting" | "contacted" | "answered";
type ServiceList = { showcase: ShowcaseRow[]; teaching: TeachingRow[] };

/** The methods of the service's `ShowcaseAdmin` entry point. A `from` is the state the page showed, and a `seen` the `reviewed_at`. */
export interface ShowcaseService {
  /** At most 500 of each kind, newest first. */
  list(tab: ServiceTab): Promise<ServiceList>;
  showcase(id: string): Promise<ShowcaseRow | null>;
  teaching(id: string): Promise<TeachingRow | null>;
  approve(id: string, from: "pending" | "rejected", seen: string | null): Promise<ServiceResult>;
  decline(id: string, from: "pending" | "approved", seen: string | null): Promise<ServiceResult>;
  setConsent(id: string, consent: "named" | "anonymous", from: Consent): Promise<ServiceResult>;
  setPicture(id: string, url: string): Promise<ServiceResult>;
  useAutomaticPicture(id: string): Promise<ServiceResult>;
  setTeachingStatus(id: string, status: "contacted" | "closed", from: "pending" | "contacted"): Promise<ServiceResult>;
  /** The title of each project, for at most 100 ids; unknown ids are left out. */
  titles(ids: string[]): Promise<Record<string, string>>;
}

export type Called<T> = { ok: true; value: T } | { ok: false; reason: "absent" | "unavailable" };

/** How long a page waits for the service. */
export const SHOWCASE_LIMIT_MS = 3_000;
/** The same, for a change that makes the service read the author's site, for 12 seconds at most. */
export const SITE_READ_LIMIT_MS = 15_000;

const serviceOf = (env: RequestEnv) => env.SHOWCASE as ShowcaseService | undefined;

/** Whether this installation has the service at all. */
export const hasShowcase = (env: RequestEnv): boolean => Boolean(serviceOf(env));

/**
 * Workers RPC adds a disposer to every object it returns, plain ones too.
 * Calling it lets go of what the call holds on the service's side; the data
 * is a copy and stays readable.
 */
function release(value: unknown): void {
  const key = (Symbol as unknown as { dispose?: symbol }).dispose;
  if (!key || typeof value !== "object" || value === null) return;
  const dispose = (value as Record<symbol, unknown>)[key];
  if (typeof dispose === "function") dispose.call(value);
}

/** Calls the service, for `limitMs` at most. An answer or a failure after that is dropped. */
export async function callShowcase<T>(
  env: RequestEnv,
  fn: (service: ShowcaseService) => Promise<T>,
  limitMs: number = SHOWCASE_LIMIT_MS,
): Promise<Called<T>> {
  const service = serviceOf(env);
  if (!service) return { ok: false, reason: "absent" };
  // Handles its own failure, so one that comes after the limit is not an unhandled rejection.
  const call = (async (): Promise<Called<T>> => {
    try {
      const value = await fn(service);
      release(value);
      return { ok: true, value };
    } catch {
      console.warn("[showcase] a call to the service failed");
      return { ok: false, reason: "unavailable" };
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Called<T>>((resolve) => {
    timer = setTimeout(() => {
      console.warn("[showcase] the service did not answer in time");
      resolve({ ok: false, reason: "unavailable" });
    }, limitMs);
  });
  try {
    return await Promise.race([call, late]);
  } finally {
    clearTimeout(timer);
  }
}

const LISTS = Symbol("lists read for this request");
const requestEnvs = new WeakMap<object, RequestEnv>();

/**
 * The bindings as one request has them. Every loader of a request gets the
 * same object, and a list read from the service through it is read once. The
 * bindings themselves outlive the request, so nothing is kept on them.
 */
export function requestEnv(cloudflare: { env: unknown }): RequestEnv {
  let env = requestEnvs.get(cloudflare);
  if (!env) {
    env = Object.create(cloudflare.env as object, { [LISTS]: { value: new Map() } }) as RequestEnv;
    requestEnvs.set(cloudflare, env);
  }
  return env;
}

/** One tab of the service's list, read once for each request. */
export function listShowcase(env: RequestEnv, tab: ServiceTab): Promise<Called<ServiceList>> {
  const lists = (env as { [LISTS]?: Map<ServiceTab, Promise<Called<ServiceList>>> })[LISTS];
  const known = lists?.get(tab);
  if (known) return known;
  const asked = callShowcase(env, (service) => service.list(tab));
  lists?.set(tab, asked);
  return asked;
}

const descending = (x: string, y: string): number => (x < y ? 1 : x > y ? -1 : 0);

/** The part of a source's rows a list page asks for, newest first and then by id, descending as text. */
export function pageOf(rows: RequestRow[], after: ListAfter | null, limit: number): RequestRow[] {
  return rows
    .filter((r) => {
      if (!after) return true;
      if (r.receivedAt !== after.receivedAt) return r.receivedAt < after.receivedAt;
      return after.sameDate && (after.id === null || r.id < after.id);
    })
    .sort((x, y) => descending(x.receivedAt, y.receivedAt) || descending(x.id, y.id))
    .slice(0, limit);
}

/** The form of the service's ids. */
export const isServiceId = (id: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(id);

/**
 * Makes a change in the service and writes its entries. Throws, and
 * calls nothing, when the person is not an administrator at this moment or
 * the first entry cannot be written.
 */
export async function withRecord(
  db: Db,
  entry: { adminId: number; action: AdminAction; subjectType: AdminSubjectType; subjectRef: string },
  call: () => Promise<Called<ServiceResult>>,
): Promise<Called<ServiceResult>> {
  await requireActor(db, entry.adminId);
  const requestRef = crypto.randomUUID();
  const write = (outcome: "requested" | "done" | "failed") =>
    db.batch([adminEntry(db, { ...entry, outcome, requestRef, when: "always" })]);

  await write("requested");
  const result = await call();
  if (!result.ok && result.reason === "unavailable") return result;
  try {
    await write(result.ok && result.value.ok ? "done" : "failed");
  } catch {
    // The change stands either way, and a request with no answer reads as "result not known".
    console.error("[showcase] the answer to a request could not be written to the record");
  }
  return result;
}

/**
 * Who brought a request to the state it has, by this Compositor's record:
 * the latest change that applied, when it is one that leads to that state.
 * Null when the change was made elsewhere, such as from the command line, and
 * when a later one has no known result, because it may have applied.
 */
export async function whoAnswered(
  db: Db,
  subject: { type: AdminSubjectType; ref: string },
  state: string,
  leadsTo: Partial<Record<AdminAction, string>>,
): Promise<{ by: AnsweredBy; adminId: number; at: string } | null> {
  const lines = await listAdminActions(db, { subject, limit: 500 });
  const last = lines.find((l) => l.outcome !== "failed" && leadsTo[l.action as AdminAction] !== undefined);
  if (!last || last.outcome !== "done" || leadsTo[last.action as AdminAction] !== state) return null;
  return { by: { name: last.administrator.name, deleted: last.administrator.deleted }, adminId: last.administrator.id, at: last.createdAt };
}
