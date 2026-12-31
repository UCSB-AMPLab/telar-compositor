/**
 * This module reads the permanent counts for the administrators' statistics
 * page, and writes the CSV of the same figures.
 *
 * A range is a run of UTC days. It is shown by day when it covers 90 days or
 * fewer and by month otherwise. Each series says the day its records start:
 * columns before it are left out, and empty columns after it are 0. The
 * figures hold counts only; the CSV carries the totals of each column and
 * nothing about one person or one site.
 *
 * @version v1.6.0-beta
 */

import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import type * as schema from "~/db/schema";
import { objects, projects, project_members, stat_days, stat_events, users } from "~/db/schema";

type Db = DrizzleD1Database<typeof schema>;

export type RangeKey = "all" | "year" | "term" | "month" | "dates";
export type Step = "day" | "month";

export interface StatRange {
  from: string;
  to: string;
  step: Step;
  key: RangeKey;
}

export interface SeriesPoint {
  /** A day (YYYY-MM-DD) or a month (YYYY-MM), by the range's step. */
  label: string;
  value: number;
  /** Set when some of the value was recovered from GitHub history. */
  recovered?: boolean;
  /** Set on a month that the range cuts, so its value covers only some of its days. */
  partial?: boolean;
}

export interface Series {
  /** The day the records start, or null when there are none. */
  start: string | null;
  points: SeriesPoint[];
}

export interface TeachingRow {
  from: string;
  to: string;
  current: boolean;
  instructors: number;
  courses: number;
  studentSites: number;
  students: number;
}

export interface Statistics {
  range: StatRange;
  totals: {
    people: number;
    sites: number;
    /** Sites that exist now and have published at least once. */
    sitesPublished: number;
    publishes: number;
    /** The day the publish records start, or null. */
    publishesSince: string | null;
    objects: number;
    objectsLinked: number;
    objectsUploaded: number;
  };
  newPeople: Series;
  newSites: Series;
  editors: Series;
  /**
   * The different people who edited or added something anywhere in the range,
   * by the chart's definition. `since` is the day the records of edits begin
   * when that is after the range's first day, and null otherwise.
   */
  editorsInRange: { count: number; since: string | null };
  publishes: Series;
  teaching: TeachingRow[];
}

/** The first day of the records of people and sites. */
export const RECORDS_START = "2026-03-01";
/** A range over this many days is shown by month. */
const DAILY_LIMIT_DAYS = 90;

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => toDay(toMs(d) + n * DAY_MS);
const daysIn = (from: string, to: string) => Math.round((toMs(to) - toMs(from)) / DAY_MS) + 1;

function isRealDay(d: string | null): d is string {
  // A month or a day past the last one either gives no time or runs into the next month.
  return d !== null && DATE.test(d) && Number.isFinite(toMs(d)) && toDay(toMs(d)) === d;
}

/** The first day of the term that holds `day`: 1 January or 1 July. */
function termStart(day: string): string {
  return `${day.slice(0, 4)}-${Number(day.slice(5, 7)) <= 6 ? "01" : "07"}-01`;
}

function termEnd(start: string): string {
  return `${start.slice(0, 4)}-${start.slice(5, 7) === "01" ? "06-30" : "12-31"}`;
}

function previousTermStart(start: string): string {
  const year = Number(start.slice(0, 4));
  return start.slice(5, 7) === "01" ? `${year - 1}-07-01` : `${year}-01-01`;
}

function stepOfRange(from: string, to: string): Step {
  return daysIn(from, to) > DAILY_LIMIT_DAYS ? "month" : "day";
}

/** The range that `params` ask for on `today` (a UTC day). */
export function parseRange(params: URLSearchParams, today: string): StatRange {
  const make = (key: RangeKey, from: string, to: string): StatRange => ({
    from,
    to,
    step: stepOfRange(from, to),
    key,
  });
  const everything = () => make("all", RECORDS_START, today);

  switch (params.get("range")) {
    case "year": {
      const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
      const index = y * 12 + (m - 1) - 11;
      const from = `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
      return make("year", from < RECORDS_START ? RECORDS_START : from, today);
    }
    case "term":
      return make("term", termStart(today), today);
    case "month":
      return make("month", addDays(today, -29), today);
    case "dates": {
      const from = params.get("from");
      const to = params.get("to");
      if (!isRealDay(from) || !isRealDay(to) || from > to || from > today) return everything();
      return make("dates", from, to > today ? today : to);
    }
    default:
      return everything();
  }
}

/** The column that holds `day`. */
const bucketOf = (day: string, step: Step) => (step === "month" ? day.slice(0, 7) : day);

/** The columns from the one that holds `from` to the one that holds `to`. */
function buckets(from: string, to: string, step: Step): string[] {
  if (from > to) return [];
  if (step === "day") {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  }
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const last = to.slice(0, 7);
  for (;;) {
    const label = `${y}-${String(m).padStart(2, "0")}`;
    out.push(label);
    if (label >= last) return out;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
}

/** Whether the range holds only some of the days of the month `label` (YYYY-MM). */
function cutByRange(label: string, range: StatRange): boolean {
  const last = new Date(Date.UTC(Number(label.slice(0, 4)), Number(label.slice(5, 7)), 0)).getUTCDate();
  return range.from > `${label}-01` || range.to < `${label}-${String(last).padStart(2, "0")}`;
}

function series(range: StatRange, start: string | null, counts: Map<string, number>, recovered?: Set<string>): Series {
  if (start === null) return { start: null, points: [] };
  const first = start > range.from ? start : range.from;
  const points = buckets(first, range.to, range.step).map((label): SeriesPoint => {
    const point: SeriesPoint = { label, value: counts.get(label) ?? 0 };
    if (recovered?.has(label)) point.recovered = true;
    if (range.step === "month" && cutByRange(label, range)) point.partial = true;
    return point;
  });
  return { start, points };
}

const num = (v: unknown) => Number(v ?? 0);

function eventCountsQuery(db: Db, kind: string, range: StatRange) {
  const len = range.step === "month" ? 7 : 10;
  const bucket = sql<string>`substr(${stat_events.day}, 1, ${len})`;
  return db
    .select({ bucket, n: sql<number>`count(*)` })
    .from(stat_events)
    .where(and(eq(stat_events.kind, kind), gte(stat_events.day, range.from), lte(stat_events.day, range.to)))
    .groupBy(bucket);
}

/**
 * Whether an object's source is an address outside the site: the same test as
 * `isExternalSource` in `app/lib/object-id.ts`, which the objects screens use to
 * tell a linked object from one the site holds. An uploaded audio file has a
 * source (its file name) that is not an address.
 */
const linkedSource = sql`(lower(substr(ltrim(${objects.source_url}), 1, 7)) = 'http://' or lower(substr(ltrim(${objects.source_url}), 1, 8)) = 'https://')`;

interface TeachingInput {
  courses: Array<{ id: number; created_at: string | null }>;
  staff: Array<{ project_id: number; user_id: number }>;
  sites: Array<{ id: number; parent: number | null }>;
  members: Array<{ project_id: number; user_id: number; role: string }>;
}

/**
 * The teaching table, from the live tables. A course belongs to the term of
 * its creation date, or to the current term when it has none. Its staff are
 * its convenor and instructors; its student sites are the sites enrolled in it;
 * its students are the people on those sites who are not staff there or on
 * the course.
 */
function teachingRows(input: TeachingInput, today: string): TeachingRow[] {
  const current = termStart(today);
  const terms = [current, previousTermStart(current)];
  const termStartOf = (createdAt: string | null) => {
    const day = createdAt && DATE.test(createdAt.slice(0, 10)) ? createdAt.slice(0, 10) : today;
    return termStart(day);
  };
  const staffOf = new Map<number, Set<number>>();
  for (const r of input.staff) {
    if (!staffOf.has(r.project_id)) staffOf.set(r.project_id, new Set());
    staffOf.get(r.project_id)!.add(r.user_id);
  }
  return terms.map((start) => {
    const courseIds = new Set(input.courses.filter((c) => termStartOf(c.created_at) === start).map((c) => c.id));
    const instructors = new Set<number>();
    for (const id of courseIds) for (const u of staffOf.get(id) ?? []) instructors.add(u);
    const parentOf = new Map<number, number>();
    for (const site of input.sites) {
      if (site.parent !== null && courseIds.has(site.parent)) parentOf.set(site.id, site.parent);
    }
    const students = new Set<number>();
    for (const m of input.members) {
      const parent = parentOf.get(m.project_id);
      if (parent === undefined || m.role === "instructor") continue;
      if (staffOf.get(parent)?.has(m.user_id)) continue;
      students.add(m.user_id);
    }
    return {
      from: start,
      to: termEnd(start),
      current: start === current,
      instructors: instructors.size,
      courses: courseIds.size,
      studentSites: parentOf.size,
      students: students.size,
    };
  });
}

/**
 * Everything the statistics page shows for `range`, read in one round trip to
 * the database. `today` is the UTC day that decides the current term.
 */
export async function readStatistics(
  db: Db,
  range: StatRange,
  today: string = new Date().toISOString().slice(0, 10),
): Promise<Statistics> {
  const len = range.step === "month" ? 7 : 10;
  const dayBucket = sql<string>`substr(${stat_days.day}, 1, ${len})`;
  const inRange = and(gte(stat_days.day, range.from), lte(stat_days.day, range.to));
  const liveMembers = and(isNull(users.deleted_at));
  const edits = or(gt(stat_days.items_edited, 0), gt(stat_days.items_added, 0));
  const courseIdsQuery = db.select({ id: projects.id }).from(projects).where(eq(projects.kind, "course"));
  const studentSiteIds = db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.kind, "site"), isNotNull(projects.parent_project_id)));

  const [
    newPeople,
    newSites,
    editorRows,
    [editorsStart],
    [editorsAcross],
    publishRows,
    [publishAll],
    [people],
    [siteTotals],
    [objectTotals],
    courses,
    staff,
    sites,
    members,
  ] = await db.batch([
    eventCountsQuery(db, "person_joined", range),
    eventCountsQuery(db, "site_created", range),
    // People who edited: distinct people with an edit or an addition. Rows
    // recovered from history name no one, and a publish or sync alone is not an edit.
    db
      .select({ bucket: dayBucket, n: sql<number>`count(distinct ${stat_days.person_ref})` })
      .from(stat_days)
      .where(
        and(
          inRange,
          eq(stat_days.recovered, false),
          edits,
        ),
      )
      .groupBy(dayBucket),
    db
      .select({ day: sql<string | null>`min(${stat_days.day})` })
      .from(stat_days)
      .where(and(eq(stat_days.recovered, false), edits)),
    // The same people, counted once over the whole range and not within each column.
    db
      .select({ n: sql<number>`count(distinct ${stat_days.person_ref})` })
      .from(stat_days)
      .where(and(inRange, eq(stat_days.recovered, false), edits)),
    db
      .select({
        bucket: dayBucket,
        n: sql<number>`sum(${stat_days.publishes})`,
        recovered: sql<number>`max(${stat_days.recovered})`,
      })
      .from(stat_days)
      .where(and(inRange, gt(stat_days.publishes, 0)))
      .groupBy(dayBucket),
    db
      .select({
        start: sql<string | null>`min(${stat_days.day})`,
        n: sql<number>`coalesce(sum(${stat_days.publishes}), 0)`,
      })
      .from(stat_days),
    db.select({ n: sql<number>`count(*)` }).from(users).where(liveMembers),
    db
      .select({
        n: sql<number>`count(*)`,
        published: sql<number>`coalesce(sum(case when ${projects.last_published_at} is not null and ${projects.last_published_at} != '' then 1 else 0 end), 0)`,
      })
      .from(projects)
      .where(eq(projects.kind, "site")),
    db
      .select({
        n: sql<number>`count(*)`,
        linked: sql<number>`coalesce(sum(case when ${linkedSource} then 1 else 0 end), 0)`,
      })
      .from(objects),
    db.select({ id: projects.id, created_at: projects.created_at }).from(projects).where(eq(projects.kind, "course")),
    db
      .select({ project_id: project_members.project_id, user_id: project_members.user_id })
      .from(project_members)
      .innerJoin(users, eq(users.id, project_members.user_id))
      .where(and(liveMembers, inArray(project_members.role, ["convenor", "instructor"]), inArray(project_members.project_id, courseIdsQuery))),
    db
      .select({ id: projects.id, parent: projects.parent_project_id })
      .from(projects)
      .where(and(eq(projects.kind, "site"), isNotNull(projects.parent_project_id))),
    db
      .select({ project_id: project_members.project_id, user_id: project_members.user_id, role: project_members.role })
      .from(project_members)
      .innerJoin(users, eq(users.id, project_members.user_id))
      .where(and(liveMembers, inArray(project_members.project_id, studentSiteIds))),
  ]);

  const toMap = (rows: Array<{ bucket: string; n: number }>) => new Map(rows.map((r) => [r.bucket, num(r.n)]));
  const objectsLinked = num(objectTotals?.linked);

  return {
    range,
    totals: {
      people: num(people?.n),
      sites: num(siteTotals?.n),
      sitesPublished: num(siteTotals?.published),
      publishes: num(publishAll?.n),
      publishesSince: publishAll?.start ?? null,
      objects: num(objectTotals?.n),
      objectsLinked,
      objectsUploaded: num(objectTotals?.n) - objectsLinked,
    },
    newPeople: series(range, RECORDS_START, toMap(newPeople)),
    newSites: series(range, RECORDS_START, toMap(newSites)),
    editors: series(range, editorsStart?.day ?? null, toMap(editorRows)),
    editorsInRange: {
      count: num(editorsAcross?.n),
      since: editorsStart?.day && editorsStart.day > range.from ? editorsStart.day : null,
    },
    publishes: series(
      range,
      publishAll?.start ?? null,
      toMap(publishRows),
      new Set(publishRows.filter((r) => num(r.recovered) === 1).map((r) => r.bucket)),
    ),
    teaching: teachingRows({ courses, staff, sites, members }, today),
  };
}

/**
 * The columns shown, one row for each day or month: counts only. A cell is
 * empty where the figure's records had not started. `publishes_recovered`
 * says whether some of the month's publishes came from GitHub history, and
 * `period_complete` whether the range holds all of the month's days.
 */
export function statisticsCsv(stats: Statistics): string {
  const { range } = stats;
  const columns: Array<[string, Series]> = [
    ["new_people", stats.newPeople],
    ["new_sites", stats.newSites],
    ["people_who_edited", stats.editors],
    ["publishes", stats.publishes],
  ];
  const lines = [[range.step, ...columns.map(([name]) => name), "publishes_recovered", "period_complete"].join(",")];
  const lookups = columns.map(([, s]) => new Map(s.points.map((p) => [p.label, p])));
  const publishes = lookups[3];
  const labels = [...new Set(columns.flatMap(([, s]) => s.points.map((p) => p.label)))].sort();
  for (const label of labels) {
    const cells = lookups.map((m) => (m.has(label) ? String(m.get(label)!.value) : ""));
    const recovered = publishes.has(label) ? (publishes.get(label)!.recovered ? "yes" : "no") : "";
    const partial = lookups.some((m) => m.get(label)?.partial);
    lines.push([label, ...cells, recovered, partial ? "no" : "yes"].join(","));
  }
  return `${lines.join("\n")}\n`;
}
