/**
 * This module reads what administrators see of people and sites: the two
 * lists, one person, the figures of the overview, and recent activity.
 *
 * It names every column it reads. The title of a site, and its web address once
 * the site was published, are the only text of a site it reads: never the text
 * of a story, page, glossary term or object, a key, a code, or the item an
 * activity entry is about.
 *
 * "Last edited" is the later of `member_editing_time.last_change_at`, a
 * timestamp, and the latest day in `stat_days`, a UTC day. The two compare as
 * text, since a day sorts before every timestamp within it, and the value is
 * returned in whichever form it has. Publishes recovered from GitHub history
 * are not edits and are left out of a site's.
 *
 * The lists run newest activity first, an order that changes while someone
 * reads them, so a page starts after the last row of the page before it (its
 * activity and its id) and not at a row number. A row that does not change is
 * therefore given exactly once. A row edited between two pages moves to the
 * top of the first page and is not on the later ones.
 *
 * @version v1.6.0-beta
 */

import { sql, type SQL } from "drizzle-orm";
import { ACTIVITY_ENTITY_TYPES, ACTIVITY_VERBS } from "~/lib/activity.server";
import type { getDb } from "~/lib/db.server";
import { listAdminActions, type AdminActionLine, type PersonShown } from "~/lib/admin-record.server";
import { suspensionColumns, suspensionJoin, suspensionOf, type Suspension, type SuspensionRow } from "~/lib/suspension.server";

type Db = ReturnType<typeof getDb>;

export const PAGE_SIZE = 50;
/** How many waiting requests the overview lists. */
export const OVERVIEW_REQUESTS = 5;

/** How many changes by administrators a person's page shows. */
export const PERSON_CHANGES = 50;

export const PEOPLE_FILTERS = ["everyone", "instructors", "administrators", "active", "suspended"] as const;
export type PeopleFilter = (typeof PEOPLE_FILTERS)[number];
export const SITE_FILTERS = ["all", "courses", "student", "unpublished"] as const;
export type SiteFilter = (typeof SITE_FILTERS)[number];

export type AdminRole = "superadmin" | "administrator" | null;
export type SiteKind = "course" | "student" | "site";

export interface ListPage<Row> {
  /** How many rows match the search and the filter, on all pages. */
  total: number;
  rows: Row[];
  /** What to pass as `page` for the rows after these; null on the last page. */
  next: string | null;
}

export interface PersonRow {
  id: number;
  name: string | null;
  login: string;
  instructor: boolean;
  role: AdminRole;
  sites: number;
  joined: string | null;
  lastEdited: string | null;
  suspended: boolean;
}

export interface SiteRow {
  id: number;
  title: string | null;
  /** The web address without its protocol. Null when none is recorded, and for a site never published. */
  address: string | null;
  /** The address to open. Null when `address` is. */
  url: string | null;
  kind: SiteKind;
  /** The person who owns the site. Null when nobody with an account does. */
  owner: { id: number; login: string } | null;
  people: number;
  objects: number;
  lastEdited: string | null;
  published: boolean;
  lastPublished: string | null;
}

export interface PersonSite {
  id: number;
  title: string | null;
  kind: SiteKind;
  /** The web address without its protocol, as `SiteRow.address` has it. */
  address: string | null;
  /** The address to open. Null when `address` is. */
  url: string | null;
  published: boolean;
  role: string;
  lastEdited: string | null;
  lastPublished: string | null;
}

export interface PersonDetail {
  id: number;
  name: string | null;
  login: string;
  email: string | null;
  language: string | null;
  instructor: boolean;
  role: AdminRole;
  /** Null while the account is in use. */
  suspension: Suspension | null;
  joined: string | null;
  lastEdited: string | null;
  sites: PersonSite[];
  /** The latest changes, `PERSON_CHANGES` at most. */
  changes: AdminActionLine[];
  /** Whether there are older ones. */
  moreChanges: boolean;
}

/** Lowercase letters that Unicode does not take apart into a plain letter and a mark. */
const LETTERS: Record<string, string> = {
  ł: "l", đ: "d", ð: "d", ħ: "h", ŧ: "t", ø: "o", ı: "i", ß: "ss", æ: "ae", œ: "oe", þ: "th", ς: "σ",
};
const LETTER = new RegExp(`[${Object.keys(LETTERS).join("")}]`, "g");

/** Text as the search compares it: lowercase, without accents, each letter in its plain form. */
export function foldText(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(LETTER, (c) => LETTERS[c]);
}

/**
 * Whether the row's own text contains the search, as a condition on `id`.
 *
 * SQLite changes the case of A to Z only and cannot take an accent off, so the
 * text is compared here. The ids found go back as one value, since D1 binds at
 * most 100 to a statement.
 */
async function matching(db: Db, q: string, id: SQL, texts: SQL): Promise<SQL> {
  const wanted = foldText(q.trim());
  if (!wanted) return sql`1`;
  const rows = await db.all<{ id: number; a: string | null; b: string | null }>(texts);
  const ids = rows.filter((r) => [r.a, r.b].some((text) => foldText(text ?? "").includes(wanted))).map((r) => r.id);
  return sql`${id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
}

/** The first day of the last 30, today included, as the statistics count them. */
export const thirtyDaysFrom = (now: Date): string => new Date(now.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);

const siteLastEdited = (id: string): SQL => sql.raw(`max(
  coalesce((SELECT max(last_change_at) FROM member_editing_time WHERE project_id = ${id}), ''),
  coalesce((SELECT max(day) FROM stat_days WHERE site_ref = 's' || ${id} AND recovered = 0), ''))`);

const siteTitle = (id: string): SQL =>
  sql.raw(`(SELECT title FROM project_config WHERE project_id = ${id} ORDER BY id LIMIT 1)`);

/** An address that was never published can hold the name of a private repository, so it is not read. */
const publishedAddress = sql.raw("CASE WHEN coalesce(p.last_published_at, '') <> '' THEN p.github_pages_url END");

const isLivePerson = sql.raw("u.deleted_at IS NULL");

/** How many sites a person belongs to, in every role: the number the People page shows. */
const personSites = (id: string): SQL => sql.raw(`(SELECT count(*) FROM project_members WHERE user_id = ${id})`);

/** The later of a person's last editing time and their latest day in the permanent counts; '' for none. */
const personLastEdited = (id: string): SQL => sql.raw(`max(
  coalesce((SELECT max(last_change_at) FROM member_editing_time WHERE user_id = ${id}), ''),
  coalesce((SELECT max(day) FROM stat_days WHERE person_ref = 'u' || ${id}), ''))`);

/**
 * The sites and the last edit of one person, read by the same expressions as
 * the People page and a person's own page, for any page that shows them.
 */
export async function readPersonFigures(db: Db, userId: number): Promise<{ sites: number; lastEdited: string | null }> {
  const found = await db.all<{ sites: number; last: string }>(
    sql`SELECT ${personSites("u.id")} AS sites, ${personLastEdited("u.id")} AS last FROM users u WHERE u.id = ${userId}`,
  );
  return { sites: found[0]?.sites ?? 0, lastEdited: found[0]?.last || null };
}

/** The last row shown, as the address carries it: its activity, then its id. */
const cursorOf = (last: string, id: number): string => `${last}_${id}`;

const CURSOR = /^(|\d{4}-\d{2}-\d{2}[0-9T:.Z+-]*)_(\d{1,15})$/;

/** Whether a list given this `page` starts at its first row, as it does for any value it did not give. */
export const isFirstPage = (page: string | null | undefined): boolean => !CURSOR.test(page ?? "");

function after(page: string | null | undefined): SQL {
  const match = CURSOR.exec(page ?? "");
  if (!match) return sql`1`;
  return sql`(last, id) < (${match[1]}, ${Number(match[2])})`;
}

/**
 * One page of `base` (a select of `id` and `last`) with the number of rows in
 * it, in one statement, so the two agree. The columns of the page are read for
 * its own rows only. An empty page is one row with no id.
 */
async function readPage<Raw extends { id: number | null; last: string | null; total: number }>(
  db: Db,
  base: SQL,
  page: string | null | undefined,
  columns: SQL,
  joins: SQL,
  size: number,
): Promise<{ total: number; raw: Raw[]; next: string | null }> {
  const found = await db.all<Raw>(sql`
    WITH base AS MATERIALIZED (${base}),
      page AS (SELECT id, last FROM base WHERE ${after(page)} ORDER BY last DESC, id DESC LIMIT ${size + 1})
    SELECT t.total, page.id, page.last, ${columns}
    FROM (SELECT count(*) AS total FROM base) t LEFT JOIN page ON 1 ${joins}
    ORDER BY page.last DESC, page.id DESC`);
  const rows = found.filter((r) => r.id !== null);
  const raw = rows.slice(0, size);
  const end = raw[raw.length - 1];
  return {
    total: found[0]?.total ?? 0,
    raw,
    next: rows.length > size ? cursorOf(end.last ?? "", end.id as number) : null,
  };
}

const roleOf = (since: string | null, addedBy: number | null): AdminRole =>
  since === null ? null : addedBy === null ? "superadmin" : "administrator";

const kindOf = (kind: string, parent: number | null): SiteKind =>
  kind === "course" ? "course" : parent !== null ? "student" : "site";

/** A web address, or null for anything that is not one, so no other link is given. */
function webAddress(value: string | null): string | null {
  if (!value || !/^https?:\/\//i.test(value) || !URL.canParse(value)) return null;
  return value;
}

/** A web address as the lists show it: without its protocol or a trailing slash. */
const addressOf = (url: string | null): string | null => url?.replace(/^https?:\/\//i, "").replace(/\/+$/, "") ?? null;

/**
 * The condition for a search of People. The text is compared with the name and
 * the username, after a leading "@" (as in "@name"). A search with an "@" in it
 * is also an email address: it finds the live account whose GitHub email, or
 * the reply email of one of whose applications, is that whole address, in any
 * case and without surrounding spaces. The email itself is never read back.
 */
async function personSearch(db: Db, q: string): Promise<SQL> {
  const typed = q.trim();
  const text = typed.startsWith("@") ? typed.slice(1) : typed;
  const byText = typed !== "" && text === ""
    ? sql`0`
    : await matching(db, text, sql.raw("u.id"),
      sql`SELECT u.id, u.github_name AS a, u.github_login AS b FROM users u WHERE ${isLivePerson}`);
  if (!typed.includes("@")) return byText;
  const address = typed.toLowerCase();
  return sql`(${byText} OR lower(trim(u.github_email)) = ${address}
    OR u.id IN (SELECT user_id FROM instructor_applications WHERE lower(trim(email)) = ${address}))`;
}

/** Live accounts, newest activity first. `page` is the `next` of the page before; `size` is how many rows a page has. */
export async function listPeople(
  db: Db,
  opts: { q: string; filter: PeopleFilter; page?: string | null; now?: Date; size?: number },
): Promise<ListPage<PersonRow>> {
  const found = await personSearch(db, opts.q);
  const where: SQL[] = [isLivePerson, found];
  if (opts.filter === "instructors") where.push(sql`u.course_access = 1`);
  if (opts.filter === "administrators") where.push(sql`u.admin_since IS NOT NULL`);
  if (opts.filter === "suspended") where.push(sql`u.suspended_at IS NOT NULL`);
  // The editing times have no index by person, so they are grouped once.
  const people = sql`
    SELECT u.id AS id, max(coalesce(e.at, ''),
      coalesce((SELECT max(day) FROM stat_days WHERE person_ref = 'u' || u.id), '')) AS last
    FROM users u
    LEFT JOIN (SELECT user_id, max(last_change_at) AS at FROM member_editing_time GROUP BY user_id) e ON e.user_id = u.id
    WHERE ${sql.join(where, sql` AND `)}`;
  const base = opts.filter === "active"
    ? sql`SELECT id, last FROM (${people}) WHERE last >= ${thirtyDaysFrom(opts.now ?? new Date())}`
    : people;
  const { total, raw, next } = await readPage<{
    id: number; last: string | null; total: number; name: string | null; login: string; course_access: number;
    admin_since: string | null; admin_added_by: number | null; created_at: string | null; sites: number;
    suspended_at: string | null;
  }>(db, base, opts.page,
    sql`u.github_name AS name, u.github_login AS login, u.course_access, u.admin_since, u.admin_added_by, u.created_at,
      u.suspended_at, ${personSites("page.id")} AS sites`,
    sql`LEFT JOIN users u ON u.id = page.id`, opts.size ?? PAGE_SIZE);
  return {
    total,
    next,
    rows: raw.map((r) => ({
      id: r.id,
      name: r.name || null,
      login: r.login,
      instructor: r.course_access === 1,
      role: roleOf(r.admin_since, r.admin_added_by),
      sites: r.sites,
      joined: r.created_at,
      lastEdited: r.last || null,
      suspended: r.suspended_at !== null,
    })),
  };
}

/** Sites and courses, newest activity first. `page` is the `next` of the page before; `size` is how many rows a page has. */
export async function listSites(
  db: Db,
  opts: { q: string; filter: SiteFilter; page?: string | null; size?: number },
): Promise<ListPage<SiteRow>> {
  const where: SQL[] = [await matching(db, opts.q, sql.raw("p.id"),
    sql`SELECT p.id, ${siteTitle("p.id")} AS a, ${publishedAddress} AS b FROM projects p`)];
  if (opts.filter === "courses") where.push(sql`p.kind = 'course'`);
  if (opts.filter === "student") where.push(sql`p.kind <> 'course' AND p.parent_project_id IS NOT NULL`);
  if (opts.filter === "unpublished") where.push(sql`coalesce(p.last_published_at, '') = ''`);
  const base = sql`SELECT p.id AS id, ${siteLastEdited("p.id")} AS last FROM projects p WHERE ${sql.join(where, sql` AND `)}`;
  const { total, raw, next } = await readPage<{
    id: number; last: string | null; total: number; title: string | null; pages_url: string | null; kind: string;
    parent: number | null; last_published_at: string | null; owner_id: number | null; owner_login: string | null;
    people: number; objects: number;
  }>(db, base, opts.page,
    sql`${siteTitle("page.id")} AS title, ${publishedAddress} AS pages_url, p.kind, p.parent_project_id AS parent, p.last_published_at,
      owner.id AS owner_id, owner.github_login AS owner_login,
      (SELECT count(*) FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = page.id AND ${isLivePerson}) AS people,
      (SELECT count(*) FROM objects o WHERE o.project_id = page.id) AS objects`,
    sql`LEFT JOIN projects p ON p.id = page.id
      LEFT JOIN users owner ON owner.id = (SELECT m.user_id FROM project_members m JOIN users u ON u.id = m.user_id
        WHERE m.project_id = page.id AND m.role = 'convenor' AND ${isLivePerson} ORDER BY m.id LIMIT 1)`,
    opts.size ?? PAGE_SIZE);
  return {
    total,
    next,
    rows: raw.map((r) => {
      const url = webAddress(r.pages_url);
      return {
        id: r.id,
        title: r.title || null,
        address: addressOf(url),
        url,
        kind: kindOf(r.kind, r.parent),
        owner: r.owner_id === null ? null : { id: r.owner_id, login: r.owner_login ?? "" },
        people: r.people,
        objects: r.objects,
        lastEdited: r.last || null,
        published: Boolean(r.last_published_at),
        lastPublished: r.last_published_at || null,
      };
    }),
  };
}

/** One live account, with its sites and what administrators changed; null when there is none. */
export async function readPerson(db: Db, userId: number): Promise<PersonDetail | null> {
  const [found, sites, changes] = await Promise.all([
    db.all<{
      id: number; name: string | null; login: string; email: string | null; language: string | null; course_access: number;
      admin_since: string | null; admin_added_by: number | null; created_at: string | null; last: string;
    } & SuspensionRow>(sql`
      SELECT u.id, u.github_name AS name, u.github_login AS login, u.github_email AS email, u.ui_locale AS language,
        u.course_access, u.admin_since, u.admin_added_by, u.created_at,
        ${personLastEdited("u.id")} AS last, ${suspensionColumns}
      FROM users u ${suspensionJoin} WHERE u.id = ${userId} AND ${isLivePerson}`),
    db.all<{
      id: number; title: string | null; kind: string; parent: number | null; role: string; last: string; last_published_at: string | null;
      pages_url: string | null;
    }>(sql`
      SELECT p.id, ${siteTitle("p.id")} AS title, p.kind, p.parent_project_id AS parent, m.role, ${siteLastEdited("p.id")} AS last,
        p.last_published_at, ${publishedAddress} AS pages_url
      FROM project_members m JOIN projects p ON p.id = m.project_id
      WHERE m.user_id = ${userId} ORDER BY last DESC, p.id DESC`),
    listAdminActions(db, { person: userId, limit: PERSON_CHANGES + 1 }),
  ]);
  const person = found[0];
  if (!person) return null;
  return {
    id: person.id,
    name: person.name || null,
    login: person.login,
    email: person.email || null,
    language: person.language || null,
    instructor: person.course_access === 1,
    role: roleOf(person.admin_since, person.admin_added_by),
    suspension: suspensionOf(person),
    joined: person.created_at,
    lastEdited: person.last || null,
    sites: sites.map((s) => {
      const url = webAddress(s.pages_url);
      return {
        id: s.id,
        title: s.title || null,
        kind: kindOf(s.kind, s.parent),
        address: addressOf(url),
        url,
        published: Boolean(s.last_published_at),
        role: s.role,
        lastEdited: s.last || null,
        lastPublished: s.last_published_at || null,
      };
    }),
    changes: changes.slice(0, PERSON_CHANGES),
    moreChanges: changes.length > PERSON_CHANGES,
  };
}

export interface AccessImpact {
  /** The courses the person owns. */
  courses: number;
  /** The student sites enrolled in them. */
  studentSites: number;
  /** The titles of those that nobody else can run; "" for one without a title. */
  withoutOtherStaff: string[];
}

/**
 * What taking a person's instructor access would stop: the courses they own,
 * which other staff can go on running. Someone else counts as staff when they
 * may run the course by the rule of `mayRunCourse`, which a suspended person
 * cannot do.
 */
export async function accessImpact(db: Db, userId: number): Promise<AccessImpact> {
  const rows = await db.all<{ title: string | null; sites: number; others: number }>(sql`
    SELECT ${siteTitle("p.id")} AS title,
      (SELECT count(*) FROM projects s WHERE s.parent_project_id = p.id) AS sites,
      EXISTS (SELECT 1 FROM project_members o JOIN users u ON u.id = o.user_id
        WHERE o.project_id = p.id AND o.user_id <> m.user_id AND ${isLivePerson} AND u.suspended_at IS NULL
          AND (o.role = 'instructor' OR (o.role = 'convenor' AND u.course_access = 1))) AS others
    FROM project_members m JOIN projects p ON p.id = m.project_id
    WHERE m.user_id = ${userId} AND m.role = 'convenor' AND p.kind = 'course' ORDER BY p.id`);
  return {
    courses: rows.length,
    studentSites: rows.reduce((n, r) => n + r.sites, 0),
    withoutOtherStaff: rows.filter((r) => r.others === 0).map((r) => r.title ?? ""),
  };
}

export interface Overview {
  people: number;
  joined: number;
  /** Sites, courses not included, as the statistics count them. */
  sites: number;
  changed: number;
  instructors: number;
  courses: number;
  studentSites: number;
}

/** The figures of the overview. */
export async function readOverview(db: Db, now: Date = new Date()): Promise<Overview> {
  const since = thirtyDaysFrom(now);
  const [figures] = await db.all<Overview>(sql`
    SELECT people.*, sites.*
    FROM (SELECT count(*) AS people, count(*) FILTER (WHERE created_at >= ${since}) AS joined,
        count(*) FILTER (WHERE course_access = 1) AS instructors
      FROM users u WHERE ${isLivePerson}) people,
    (SELECT count(*) FILTER (WHERE kind <> 'course') AS sites,
        count(*) FILTER (WHERE kind <> 'course' AND ${siteLastEdited("p.id")} >= ${since}) AS changed,
        count(*) FILTER (WHERE kind = 'course') AS courses,
        count(*) FILTER (WHERE kind <> 'course' AND parent_project_id IS NOT NULL) AS studentSites
      FROM projects p) sites`);
  return figures;
}

export interface ActivityLine {
  id: number;
  site: string | null;
  /** One of `ACTIVITY_VERBS`, or "other" for any other value in the column. */
  verb: string;
  /** One of `ACTIVITY_ENTITY_TYPES`, or "other". */
  entityType: string;
  /** Null for a change no person made. */
  person: PersonShown | null;
  at: string;
}

const known = (values: readonly string[], value: string): string => (values.includes(value) ? value : "other");

/**
 * The latest entries of every site's activity: the site, the kind of change,
 * and who. The columns that say which item it was are not read. Saving a site's
 * settings writes one entry for each setting, so of the settings a person
 * changed on a site in a day only the last entry is listed.
 */
export async function recentActivity(db: Db, limit: number): Promise<ActivityLine[]> {
  const rows = await db.all<{
    id: number; site: string | null; verb: string; entity_type: string; at: string;
    person_id: number | null; name: string | null; login: string | null; deleted_at: string | null;
  }>(sql`
    SELECT a.id, ${siteTitle("a.project_id")} AS site, a.verb, a.entity_type, a.created_at AS at,
      u.id AS person_id, u.github_name AS name, u.github_login AS login, u.deleted_at
    FROM activity_log a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.entity_type <> 'config' OR NOT EXISTS (
      SELECT 1 FROM activity_log b WHERE b.project_id = a.project_id AND b.created_at >= substr(a.created_at, 1, 10)
        AND b.id > a.id AND b.entity_type = 'config' AND b.actor_user_id IS a.actor_user_id
        AND substr(b.created_at, 1, 10) = substr(a.created_at, 1, 10))
    ORDER BY a.id DESC LIMIT ${limit}`);
  return rows.map((r) => ({
    id: r.id,
    site: r.site || null,
    verb: known(ACTIVITY_VERBS, r.verb),
    entityType: known(ACTIVITY_ENTITY_TYPES, r.entity_type),
    person: r.person_id === null
      ? null
      : { id: r.person_id, name: r.deleted_at ? null : r.login || r.name, deleted: r.deleted_at !== null },
    at: r.at,
  }));
}
