/**
 * The requests that wait for an administrator's answer, as the "To review"
 * list and one request's page read them.
 *
 * Each source of requests has one reader (`RequestSourceReader`), looked up by
 * source in `READERS`; this module merges what they return and knows nothing
 * else about a source. The rules every reader keeps:
 *
 * - Dates are compared as text, everywhere. Applications carry milliseconds
 *   and the telar.org sources may not, so two rows of one second are ordered
 *   by their text and not by which came first; the order is the same on every
 *   page, which is what paging needs.
 * - Rows are merged by date, newest first, then by source (the order of
 *   `SOURCES`), then in the reader's own order. For rows of one date a reader
 *   orders by id, descending, and its condition for "after the cursor's row"
 *   is the same comparison: by number for applications, as text for telar.org.
 * - A page starts after the last row of the page before it, which the cursor
 *   names by date, source and id, so a row that does not change is given once
 *   however the other sources change meanwhile.
 * - The service behind the telar.org sources has no cursor and gives at most
 *   500 of each kind on a tab, the newest. Their readers filter and cut that
 *   in memory, so older ones are neither listed nor counted.
 *
 * The telar.org sources are in another service, and one of them failing never
 * breaks the area: whatever it throws while listing or counting is
 * `unavailable`, and the rest is shown. A failure of the Compositor's own
 * database is an error. `telarOrg` is `absent` when this installation has no
 * telar.org source, `unavailable` when one could not answer, and `ok`
 * otherwise.
 *
 * @version v1.6.0-beta
 */

import { applicationReader } from "~/lib/request-application.server";
import { showcaseReader } from "~/lib/request-showcase.server";
import { telarReader } from "~/lib/request-telar.server";

// biome-ignore lint/suspicious/noExplicitAny: drizzle DB type is route-scoped
export type Db = any;
export type RequestEnv = Record<string, unknown>;

export const SOURCES = ["application", "telar", "showcase"] as const;
export type RequestSource = (typeof SOURCES)[number];

const onTelarOrg = (source: RequestSource): boolean => source !== "application";

/** What a request came to, in the words of the list; a reader gives its source's states these names. */
export type RequestStatus = "waiting" | "approved" | "declined" | "withdrawn" | "contacted" | "closed";

export type RequestRow = {
  source: RequestSource;
  id: string;
  title: string;
  from: string;
  /** Compared as text. */
  receivedAt: string;
  status: RequestStatus;
};

/** `contacted` holds the requests an administrator has written to and is waiting on; only telar.org requests have that state. */
export type RequestTab = "waiting" | "contacted" | "answered";
export type TelarOrgState = "ok" | "unavailable" | "absent";

/** The rows on one page of the list. */
export const PAGE_SIZE = 50;

/** Where a reader starts: after the row the cursor names. */
export type ListAfter = {
  receivedAt: string;
  /** The id of the cursor's row when it is this reader's own; null for another source's. */
  id: string | null;
  /** Whether rows with the cursor's own date still follow it. */
  sameDate: boolean;
};

export type Formatting = { locale: string; now: Date };

/** What a reader gets to read one request: who is reading, and the address's own parameters. */
export type ReadInput = Formatting & { adminId: number; query: URLSearchParams };

/** What an action does for the page: go to an address, or hand data to the page. */
export type Answer = { redirect: string } | { data: unknown };

/** What a page gets for a request whose source did not answer. */
export type Unavailable = { unavailable: true };

export interface RequestSourceReader {
  source: RequestSource;
  /** Whether this installation has the source. Left out, it always does. */
  present?(env: RequestEnv): boolean;
  /** Whether `id` has the form this source's ids have. */
  isId(id: string): boolean;
  /** At most `limit` rows of the tab after `after`: newest first, and by id, descending, within a date. */
  list(
    db: Db,
    env: RequestEnv,
    tab: RequestTab,
    after: ListAfter | null,
    limit: number,
  ): Promise<{ rows: RequestRow[]; unavailable?: boolean }>;
  /** How many wait; null when the source did not answer. */
  countWaiting(db: Db, env: RequestEnv): Promise<number | null>;
  /** How many have been written to and wait on the person; left out for a source with no such state. */
  countContacted?(db: Db, env: RequestEnv): Promise<number | null>;
  /** One request shaped for its view, null when there is none, or `Unavailable`. */
  read(db: Db, env: RequestEnv, id: string, input: ReadInput): Promise<unknown | Unavailable | null>;
  /**
   * The answer to a button pressed on the request's page. A source that does
   * not answer is data for the page, with what the administrator typed.
   */
  act(
    db: Db,
    env: RequestEnv,
    input: { id: string; adminId: number; form: FormData; fmt: Formatting },
  ): Promise<Answer>;
}

export const READERS: Partial<Record<RequestSource, RequestSourceReader>> = {
  application: applicationReader,
  telar: telarReader,
  showcase: showcaseReader,
};

type Readers = Partial<Record<RequestSource, RequestSourceReader>>;

/** The readers of the sources this installation has, in the order of `SOURCES`. */
const activeReaders = (env: RequestEnv, readers: Readers): RequestSourceReader[] =>
  SOURCES.flatMap((s) => {
    const reader = readers[s];
    return reader && (reader.present?.(env) ?? true) ? [reader] : [];
  });

/** The reader of a source, or null for a name that is no source this installation has. */
export function readerOf(source: string, env: RequestEnv, readers: Readers = READERS): RequestSourceReader | null {
  return activeReaders(env, readers).find((r) => r.source === source) ?? null;
}

/** Runs `ask`; a telar.org source that throws gives `otherwise`. */
async function guarded<T>(source: RequestSource, ask: () => Promise<T>, otherwise: T): Promise<T> {
  if (!onTelarOrg(source)) return ask();
  try {
    return await ask();
  } catch {
    console.warn("[review] a telar.org source could not be read");
    return otherwise;
  }
}

const sourceRank = (source: RequestSource): number => SOURCES.indexOf(source);

/** The cursor of a row: its date, source and id. */
export const cursorOf = (row: RequestRow): string => `${row.receivedAt}|${row.source}|${row.id}`;

/** Read a cursor from an address; null for anything that is not one. */
export function parseCursor(
  page: string | null | undefined,
): { receivedAt: string; source: RequestSource; id: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2}[0-9T:.Z+-]{0,40})\|([a-z]{1,20})\|([A-Za-z0-9_-]{1,64})$/.exec(page ?? "");
  if (!m || !(SOURCES as readonly string[]).includes(m[2])) return null;
  return { receivedAt: m[1], source: m[2] as RequestSource, id: m[3] };
}

/** Whether a list given this `page` starts at its first row, as it does for any value it did not give. */
export const isFirstPage = (page: string | null | undefined): boolean => parseCursor(page) === null;

/** What a reader of `source` starts after, given the cursor. */
function afterFor(
  cursor: { receivedAt: string; source: RequestSource; id: string },
  source: RequestSource,
): ListAfter {
  if (source === cursor.source) return { receivedAt: cursor.receivedAt, id: cursor.id, sameDate: true };
  return { receivedAt: cursor.receivedAt, id: null, sameDate: sourceRank(source) > sourceRank(cursor.source) };
}

/**
 * One page of the requests on a tab, newest first, merged across sources.
 * `page` is the `next` of the page before; `waiting` counts every request
 * that waits, on the tab or not, and, when `withContacted` is set, `contacted` every one written to.
 */
export async function listRequests(
  db: Db,
  env: RequestEnv,
  tab: RequestTab,
  opts: { page?: string | null; readers?: Readers; withContacted?: boolean } = {},
): Promise<{ rows: RequestRow[]; next: string | null; waiting: number; contacted: number; telarOrg: TelarOrgState }> {
  const active = activeReaders(env, opts.readers ?? READERS);
  const cursor = parseCursor(opts.page);

  type Found = { rows: RequestRow[]; unavailable?: boolean };
  const answers = await Promise.all(
    active.map(async (reader) => {
      const { source } = reader;
      const after = cursor ? afterFor(cursor, source) : null;
      const [found, waiting, contacted] = await Promise.all([
        guarded<Found>(source, () => reader.list(db, env, tab, after, PAGE_SIZE + 1), { rows: [], unavailable: true }),
        guarded<number | null>(source, () => reader.countWaiting(db, env), null),
        opts.withContacted && reader.countContacted ? guarded<number | null>(source, () => reader.countContacted!(db, env), null) : Promise.resolve(0),
      ]);
      return {
        source,
        rows: found.rows,
        waiting,
        contacted,
        unavailable: found.unavailable === true || waiting === null || contacted === null,
      };
    }),
  );

  // Newest first. `answers` follows the order of `SOURCES` and the sort is
  // stable, so rows of one date stay grouped by source and, within a source,
  // in the order the reader gave them.
  const merged = answers
    .flatMap((a) => a.rows)
    .sort((x, y) => (x.receivedAt < y.receivedAt ? 1 : x.receivedAt > y.receivedAt ? -1 : 0));
  const rows = merged.slice(0, PAGE_SIZE);
  const telarOrg = answers.filter((a) => onTelarOrg(a.source));
  return {
    rows,
    next: merged.length > PAGE_SIZE ? cursorOf(rows[rows.length - 1]) : null,
    waiting: answers.reduce((n, a) => n + (a.waiting ?? 0), 0),
    contacted: answers.reduce((n, a) => n + (a.contacted ?? 0), 0),
    telarOrg: telarOrg.length === 0 ? "absent" : telarOrg.some((a) => a.unavailable) ? "unavailable" : "ok",
  };
}

/**
 * How many requests wait for an answer: in the Compositor, and on telar.org.
 * They are apart so that a page can show the first without waiting for the
 * second, which never rejects. `telarOrg` gives null when no telar.org source
 * answered, and is itself null when this installation has none.
 */
export function countWaiting(
  db: Db,
  env: RequestEnv,
  readers: Readers = READERS,
): { compositor: Promise<number>; telarOrg: Promise<number | null> | null } {
  const active = activeReaders(env, readers);
  const count = async (some: RequestSourceReader[]): Promise<number | null> => {
    const counts = await Promise.all(some.map((r) => guarded<number | null>(r.source, () => r.countWaiting(db, env), null)));
    const known = counts.filter((n) => n !== null);
    return some.length > 0 && known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
  };
  const elsewhere = active.filter((r) => onTelarOrg(r.source));
  return {
    compositor: count(active.filter((r) => !onTelarOrg(r.source))).then((n) => n ?? 0),
    telarOrg: elsewhere.length > 0 ? count(elsewhere) : null,
  };
}

/** One request shaped for its view, or null for an unknown source, a malformed id, or nothing behind it. */
export async function getRequest(
  db: Db,
  env: RequestEnv,
  source: string,
  id: string,
  input: ReadInput,
): Promise<{ source: RequestSource; id: string; request: unknown } | null> {
  const reader = readerOf(source, env);
  if (!reader || !reader.isId(id)) return null;
  const request = await reader.read(db, env, id, input);
  return request === null ? null : { source: reader.source, id, request };
}
