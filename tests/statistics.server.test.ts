/**
 * The statistics read: which days a range covers, how the permanent counts
 * are grouped into days or months, and what the CSV holds.
 *
 * Rows are written straight into `stat_days` and `stat_events` of an
 * in-memory database built from the migrations.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, beforeEach } from "vitest";
import { drizzle } from "drizzle-orm/d1";

import * as schema from "~/db/schema";
import { users, projects, project_members, objects } from "~/db/schema";
import { parseRange, readStatistics, statisticsCsv } from "~/lib/statistics.server";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";
import { countD1 } from "./helpers/d1-calls";

let memory: MemoryD1;
let db: ReturnType<typeof drizzle<typeof schema>>;

const TODAY = "2026-12-29";
const q = (s: string) => new URLSearchParams(s);
const all = () => parseRange(q(""), TODAY);

beforeEach(() => {
  memory = createMemoryD1();
  db = drizzle(asD1(memory), { schema });
});

function day(
  d: string,
  person: string,
  site: string,
  counts: Partial<{ items_edited: number; items_added: number; publishes: number; syncs: number; recovered: boolean }> = {},
) {
  return db.insert(schema.stat_days).values({ day: d, person_ref: person, site_ref: site, ...counts });
}

function event(d: string, kind: string, ref: string) {
  return db.insert(schema.stat_events).values({ day: d, kind, ref });
}

let nextUser = 0;
async function user(extra: Partial<typeof users.$inferInsert> = {}): Promise<number> {
  nextUser += 1;
  const rows = await db
    .insert(users)
    .values({
      github_id: 9000 + nextUser,
      github_login: `person${nextUser}`,
      encrypted_access_token: "enc",
      encrypted_refresh_token: "enc",
      access_token_expires_at: "2027-01-01T00:00:00Z",
      refresh_token_expires_at: "2027-01-01T00:00:00Z",
      ...extra,
    })
    .returning({ id: users.id });
  return rows[0].id;
}

let nextRepo = 0;
async function project(owner: number, kind: "site" | "course", parent: number | null = null): Promise<number> {
  nextRepo += 1;
  const rows = await db
    .insert(projects)
    .values({
      user_id: owner,
      github_repo_full_name: `o/r${nextRepo}`,
      installation_id: 1,
      kind,
      parent_project_id: parent,
    })
    .returning({ id: projects.id });
  return rows[0].id;
}

describe("parseRange", () => {
  it("defaults to everything since March 2026", () => {
    expect(parseRange(q(""), TODAY)).toEqual({ from: "2026-03-01", to: TODAY, step: "month", key: "all" });
  });

  it("last 12 months starts on the first of the month eleven months back", () => {
    expect(parseRange(q("range=year"), "2027-06-15")).toEqual({ from: "2026-07-01", to: "2027-06-15", step: "month", key: "year" });
  });

  it("last 12 months never starts before the records do", () => {
    expect(parseRange(q("range=year"), "2026-08-10").from).toBe("2026-03-01");
  });

  it("this term is January to June or July to December", () => {
    expect(parseRange(q("range=term"), "2026-05-20")).toMatchObject({ from: "2026-01-01", to: "2026-05-20", key: "term" });
    expect(parseRange(q("range=term"), TODAY)).toMatchObject({ from: "2026-07-01", to: TODAY, step: "month", key: "term" });
  });

  it("last 30 days is 30 days counting today, shown by day", () => {
    expect(parseRange(q("range=month"), TODAY)).toEqual({ from: "2026-11-30", to: TODAY, step: "day", key: "month" });
  });

  it("chosen dates are used when both are real and in order", () => {
    expect(parseRange(q("range=dates&from=2026-05-01&to=2026-05-31"), TODAY)).toEqual({
      from: "2026-05-01",
      to: "2026-05-31",
      step: "day",
      key: "dates",
    });
  });

  it("an invalid, reversed or future range falls back to everything", () => {
    for (const s of [
      "range=dates&from=2026-02-30&to=2026-05-31",
      "range=dates&from=2026-13-01&to=2026-12-29",
      "range=dates&from=2026-05-01&to=2026-05-32",
      "range=dates&from=2026-00-10&to=2026-05-31",
      "range=dates&from=nope&to=2026-05-31",
      "range=dates&from=2026-06-01&to=2026-05-01",
      "range=dates&from=2027-01-01&to=2027-02-01",
      "range=dates&from=2026-06-01",
      "range=forever",
    ]) {
      expect(parseRange(q(s), TODAY), s).toMatchObject({ from: "2026-03-01", to: TODAY, key: "all" });
    }
  });

  it("a chosen end after today is cut to today", () => {
    expect(parseRange(q("range=dates&from=2026-12-01&to=2027-03-01"), TODAY).to).toBe(TODAY);
  });

  it("91 days is monthly and 90 days is daily", () => {
    // 2026-10-01 to 2026-12-29 is 90 days counting both ends.
    expect(parseRange(q("range=dates&from=2026-10-01&to=2026-12-29"), TODAY).step).toBe("day");
    expect(parseRange(q("range=dates&from=2026-09-30&to=2026-12-29"), TODAY).step).toBe("month");
  });
});

describe("readStatistics", () => {
  it("a person who edited on three days of a month counts once in that month", async () => {
    await day("2026-09-02", "u1", "s1", { items_edited: 3 });
    await day("2026-09-10", "u1", "s1", { items_edited: 1 });
    await day("2026-09-20", "u1", "s2", { items_added: 2 });
    await day("2026-09-20", "u2", "s2", { items_edited: 1 });
    const stats = await readStatistics(db, all(), TODAY);
    const september = stats.editors.points.find((p) => p.label === "2026-09");
    expect(september?.value).toBe(2);
  });

  it("counts each day on its own when the range is shown by day", async () => {
    await day("2026-12-20", "u1", "s1", { items_edited: 1 });
    await day("2026-12-21", "u1", "s1", { items_edited: 1 });
    const range = parseRange(q("range=month"), TODAY);
    const stats = await readStatistics(db, range, TODAY);
    // The records start on the 20th, so the earlier days are absent.
    expect(stats.editors.points).toHaveLength(10);
    expect(stats.editors.points.filter((p) => p.value === 1).map((p) => p.label)).toEqual(["2026-12-20", "2026-12-21"]);
  });

  it("publishing alone does not make someone a person who edited", async () => {
    await day("2026-09-02", "u1", "s1", { publishes: 4, syncs: 1 });
    await day("2026-09-03", "u2", "s1", { items_edited: 1 });
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.editors.points.find((p) => p.label === "2026-09")?.value).toBe(1);
    expect(stats.publishes.points.find((p) => p.label === "2026-09")?.value).toBe(4);
  });

  it("rows recovered from history never make a person who edited", async () => {
    await day("2026-04-01", "u1", "s1", { items_edited: 1 });
    await day("2026-04-02", "recovered", "s1", { publishes: 3, items_edited: 1, recovered: true });
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.editors.points.find((p) => p.label === "2026-04")?.value).toBe(1);
  });

  it("empty months appear as 0, and months before the records start are absent", async () => {
    await day("2026-06-07", "u1", "s1", { items_edited: 1 });
    await day("2026-09-10", "u1", "s1", { items_edited: 1 });
    await event("2026-03-05", "person_joined", "u1");
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.editors.start).toBe("2026-06-07");
    expect(stats.editors.points.map((p) => p.label)).toEqual([
      "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
    ]);
    expect(stats.editors.points.map((p) => p.value)).toEqual([1, 0, 0, 1, 0, 0, 0]);
    expect(stats.newPeople.start).toBe("2026-03-01");
    expect(stats.newPeople.points[0]).toEqual({ label: "2026-03", value: 1 });
    expect(stats.newPeople.points).toHaveLength(10);
  });

  it("a series with no records has no points and no start", async () => {
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.publishes).toEqual({ start: null, points: [] });
  });

  it("marks a month that holds recovered publishes", async () => {
    await day("2026-04-02", "recovered", "s1", { publishes: 3, recovered: true });
    await day("2026-06-09", "u1", "s1", { publishes: 2 });
    const stats = await readStatistics(db, all(), TODAY);
    const byLabel = Object.fromEntries(stats.publishes.points.map((p) => [p.label, p]));
    expect(stats.publishes.start).toBe("2026-04-02");
    expect(byLabel["2026-04"]).toEqual({ label: "2026-04", value: 3, recovered: true });
    expect(byLabel["2026-06"]).toEqual({ label: "2026-06", value: 2 });
  });

  it("keeps the true start of the records when the range begins later", async () => {
    await day("2026-06-07", "u1", "s1", { items_edited: 1 });
    await day("2026-12-25", "u1", "s1", { items_edited: 1 });
    const stats = await readStatistics(db, parseRange(q("range=month"), TODAY), TODAY);
    expect(stats.editors.start).toBe("2026-06-07");
    expect(stats.editors.points[0].label).toBe("2026-11-30");
  });

  it("courses are not counted as sites once one exists", async () => {
    const a = await user();
    const s1 = await project(a, "site");
    await project(a, "site");
    await project(a, "course");
    await event("2026-04-02", "site_created", `s${s1}`);
    await event("2026-04-03", "site_created", "s2");
    await event("2026-04-04", "course_created", "s3");
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.totals.sites).toBe(2);
    expect(stats.newSites.points.find((p) => p.label === "2026-04")?.value).toBe(2);
  });

  it("people and objects count what exists now, and a deleted account is not a person", async () => {
    const a = await user();
    await user();
    await user({ deleted_at: "2026-10-01T00:00:00Z" });
    const s = await project(a, "site");
    await db.insert(objects).values([
      { project_id: s, object_id: "a", origin: "compositor", source_url: "https://example.org/manifest.json" },
      { project_id: s, object_id: "b", origin: "repo", source_url: "  HTTP://example.org/b/manifest.json" },
      // An uploaded audio file is registered with its file name, which is not an address.
      { project_id: s, object_id: "c", origin: "repo", source_url: "c.mp3" },
      { project_id: s, object_id: "d", origin: "repo", source_url: "" },
      { project_id: s, object_id: "e", origin: "repo", source_url: null },
    ]);
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.totals.people).toBe(2);
    expect(stats.totals.objects).toBe(5);
    expect(stats.totals.objectsLinked).toBe(2);
    expect(stats.totals.objectsUploaded).toBe(3);
  });

  it("totals count every publish on record, and the sites that have ever published", async () => {
    const a = await user();
    const s1 = await project(a, "site");
    const s2 = await project(a, "site");
    const s3 = await project(a, "site");
    await project(a, "course");
    // Published before the records start: only the project row knows.
    memory.raw.exec(`UPDATE projects SET last_published_at = '2026-04-01T00:00:00Z' WHERE id IN (${s1}, ${s3})`);
    memory.raw.exec(`UPDATE projects SET last_published_at = '' WHERE id = ${s2}`);
    await day("2026-06-07", "u1", `s${s1}`, { publishes: 2 });
    await day("2026-07-01", "u1", `s${s1}`, { publishes: 1 });
    await day("2026-07-02", "u1", "sgone", { publishes: 5 });
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.totals.publishes).toBe(8);
    expect(stats.totals.publishesSince).toBe("2026-06-07");
    expect(stats.totals.sitesPublished).toBe(2);
  });

  it("teaching reads the live tables: each course belongs to the term it was created in", async () => {
    const teacher = await user();
    const coteacher = await user();
    const course = await project(teacher, "course");
    const oldCourse = await project(teacher, "course");
    const undated = await project(teacher, "course");
    memory.raw.exec(`UPDATE projects SET created_at = '2026-09-02T10:00:00Z' WHERE id = ${course}`);
    memory.raw.exec(`UPDATE projects SET created_at = '2026-03-01T10:00:00Z' WHERE id = ${oldCourse}`);
    memory.raw.exec(`UPDATE projects SET created_at = '' WHERE id = ${undated}`);
    const sA = await project(teacher, "site", course);
    const sB = await project(teacher, "site", course);
    const sOld = await project(teacher, "site", oldCourse);
    await project(teacher, "site");
    const stu1 = await user();
    const stu2 = await user();
    const gone = await user();
    const assistant = await user();
    const members: Array<[number, number, "convenor" | "collaborator" | "instructor"]> = [
      [course, teacher, "convenor"], [course, coteacher, "instructor"],
      [oldCourse, teacher, "convenor"], [undated, teacher, "convenor"],
      [sA, stu1, "convenor"], [sA, stu2, "collaborator"], [sB, stu1, "convenor"],
      [sA, teacher, "convenor"], [sA, coteacher, "instructor"], [sB, teacher, "instructor"],
      [sA, gone, "collaborator"], [sB, assistant, "instructor"], [sOld, stu2, "convenor"],
    ];
    for (const [site, uid, role] of members) {
      await db.insert(project_members).values({ project_id: site, user_id: uid, role });
    }
    // The account is deleted after it joined: its membership row stays.
    memory.raw.exec(`UPDATE users SET deleted_at = '2026-10-01T00:00:00Z' WHERE id = ${gone}`);
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.teaching).toEqual([
      // The undated course goes to the current term.
      { from: "2026-07-01", to: "2026-12-31", current: true, instructors: 2, courses: 2, studentSites: 2, students: 2 },
      { from: "2026-01-01", to: "2026-06-30", current: false, instructors: 1, courses: 1, studentSites: 1, students: 1 },
    ]);
  });

  it("a recovered and a recorded publish in one month are added, and the month is marked recovered", async () => {
    await day("2026-06-02", "recovered", "s1", { publishes: 3, recovered: true });
    await day("2026-06-20", "u1", "s1", { publishes: 2 });
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.publishes.start).toBe("2026-06-02");
    expect(stats.publishes.points.find((p) => p.label === "2026-06")).toEqual({ label: "2026-06", value: 5, recovered: true });
    expect(stats.totals.publishes).toBe(5);
  });

  it("one person on two sites on the same day, and on other days, counts once in that month", async () => {
    await day("2026-09-02", "u1", "s1", { items_edited: 1 });
    await day("2026-09-02", "u1", "s2", { items_edited: 1 });
    await day("2026-09-03", "u1", "s3", { items_added: 1 });
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.editors.points.find((p) => p.label === "2026-09")?.value).toBe(1);
    const daily = await readStatistics(db, parseRange(q("range=dates&from=2026-09-01&to=2026-09-30"), TODAY), TODAY);
    expect(daily.editors.points.find((p) => p.label === "2026-09-02")?.value).toBe(1);
  });

  it("events on the first and the last day of a month fall in that month", async () => {
    await event("2026-04-01", "person_joined", "u1");
    await event("2026-04-30", "person_joined", "u2");
    await event("2026-05-01", "person_joined", "u3");
    const monthly = await readStatistics(db, all(), TODAY);
    const byMonth = Object.fromEntries(monthly.newPeople.points.map((p) => [p.label, p.value]));
    expect([byMonth["2026-03"], byMonth["2026-04"], byMonth["2026-05"]]).toEqual([0, 2, 1]);
    // A range that starts or ends on those days holds them.
    const edge = await readStatistics(db, parseRange(q("range=dates&from=2026-04-30&to=2026-05-01"), TODAY), TODAY);
    expect(edge.newPeople.points).toEqual([{ label: "2026-04-30", value: 1 }, { label: "2026-05-01", value: 1 }]);
    const before = await readStatistics(db, parseRange(q("range=dates&from=2026-04-02&to=2026-04-29"), TODAY), TODAY);
    expect(before.newPeople.points.every((p) => p.value === 0)).toBe(true);
  });

  it("a month the range cuts is marked partial, and a whole month or a day is not", async () => {
    const edges = async (qs: string, now = TODAY) =>
      (await readStatistics(db, parseRange(q(qs), now), now)).newPeople.points
        .filter((p) => p.partial)
        .map((p) => p.label);
    expect(await edges("")).toEqual(["2026-12"]);
    expect(await edges("range=dates&from=2026-03-15&to=2026-12-29")).toEqual(["2026-03", "2026-12"]);
    expect(await edges("range=dates&from=2026-03-01&to=2026-12-31", "2026-12-31")).toEqual([]);
    expect(await edges("range=year", "2027-06-15")).toEqual(["2027-06"]);
    expect(await edges("range=month")).toEqual([]);
    expect(await edges("range=dates&from=2026-12-02&to=2026-12-29")).toEqual([]);
    // The last day of a month ends it.
    expect(await edges("range=dates&from=2026-03-01&to=2026-11-30", "2026-11-30")).toEqual([]);
  });

  it("people who edited start on the first day of an edit, not of any row", async () => {
    await day("2026-04-02", "u1", "s1", { publishes: 4, syncs: 2 });
    await day("2026-06-07", "u1", "s1", { items_edited: 1 });
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.editors.start).toBe("2026-06-07");
    expect(stats.publishes.start).toBe("2026-04-02");
  });

  it("an empty database gives zero totals, empty series where nothing is recorded, and empty terms", async () => {
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.totals).toEqual({
      people: 0, sites: 0, sitesPublished: 0, publishes: 0, publishesSince: null,
      objects: 0, objectsLinked: 0, objectsUploaded: 0,
    });
    expect(stats.editors).toEqual({ start: null, points: [] });
    expect(stats.publishes).toEqual({ start: null, points: [] });
    expect(stats.newPeople.points.every((p) => p.value === 0)).toBe(true);
    expect(stats.newPeople.points).toHaveLength(10);
    expect(stats.teaching.map((r) => [r.instructors, r.courses, r.studentSites, r.students])).toEqual([[0, 0, 0, 0], [0, 0, 0, 0]]);
    expect(statisticsCsv(stats).split("\n")[0]).toContain("period_complete");
  });

  it("counts a person who edited in two months once over the whole range, where the chart counts them in each", async () => {
    await day("2026-08-05", "u1", "s1", { items_edited: 1 });
    await day("2026-09-05", "u1", "s1", { items_added: 1 });
    await day("2026-09-06", "u2", "s1", { items_edited: 2 });
    await day("2026-09-07", "u3", "s1", { publishes: 2 });
    await day("2026-09-08", "u4", "s1", { items_edited: 1, recovered: true });
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.editors.points.filter((p) => p.value > 0).map((p) => p.value)).toEqual([1, 2]);
    expect(stats.editorsInRange).toEqual({ count: 2, since: "2026-08-05" });
  });

  it("counts the people between the chosen dates only, and says when the records began after the first of them", async () => {
    await day("2026-06-01", "u1", "s1", { items_edited: 1 });
    await day("2026-09-05", "u2", "s1", { items_edited: 1 });
    await day("2026-12-01", "u3", "s1", { items_edited: 1 });
    const range = parseRange(q("range=dates&from=2026-05-01&to=2026-10-31"), TODAY);
    const stats = await readStatistics(db, range, TODAY);
    expect(stats.editorsInRange).toEqual({ count: 2, since: "2026-06-01" });
    const later = await readStatistics(db, parseRange(q("range=dates&from=2026-07-01&to=2026-10-31"), TODAY), TODAY);
    expect(later.editorsInRange).toEqual({ count: 1, since: null });
  });

  it("has no start and no one counted where nothing was recorded", async () => {
    const stats = await readStatistics(db, all(), TODAY);
    expect(stats.editorsInRange).toEqual({ count: 0, since: null });
  });

  it("reads everything in one round trip", async () => {
    const counted = countD1(asD1(memory));
    const countedDb = drizzle(counted.db, { schema });
    await readStatistics(countedDb, all(), TODAY);
    expect(counted.trips).toBe(1);
  });
});

describe("statisticsCsv", () => {
  it("the CSV has a header, totals only, and no reference, name, or title", async () => {
    const a = await user({ github_login: "secretname", github_name: "Secret Name" });
    await project(a, "site");
    await day("2026-09-02", `u${a}`, "s1", { items_edited: 1, publishes: 2 });
    await event("2026-09-03", "person_joined", `u${a}`);
    await event("2026-09-04", "site_created", "s1");
    const stats = await readStatistics(db, all(), TODAY);
    const csv = statisticsCsv(stats);
    const lines = csv.trimEnd().split("\n");
    expect(lines[0]).toBe("month,new_people,new_sites,people_who_edited,publishes,publishes_recovered,period_complete");
    expect(lines.find((l) => l.startsWith("2026-09"))).toBe("2026-09,1,1,1,2,no,yes");
    expect(lines.find((l) => l.startsWith("2026-03"))).toBe("2026-03,0,0,,,,yes");
    // December holds only the days up to today.
    expect(lines.find((l) => l.startsWith("2026-12"))).toBe("2026-12,0,0,0,0,no,no");
    expect(lines).toHaveLength(1 + 10);
    expect(csv).not.toMatch(/secret|u\d|s\d|person\d/i);
  });

  it("says in the CSV which months hold recovered publishes and which are cut by the range", async () => {
    await day("2026-04-02", "recovered", "s1", { publishes: 3, recovered: true });
    await day("2026-05-02", "u1", "s1", { publishes: 1 });
    const stats = await readStatistics(db, parseRange(q("range=dates&from=2026-03-15&to=2026-07-10"), TODAY), TODAY);
    expect(stats.range.step).toBe("month");
    const rows = Object.fromEntries(statisticsCsv(stats).trimEnd().split("\n").slice(1).map((l) => [l.slice(0, 7), l.split(",")]));
    expect(rows["2026-03"].slice(4)).toEqual(["", "", "no"]);
    expect(rows["2026-04"].slice(4)).toEqual(["3", "yes", "yes"]);
    expect(rows["2026-05"].slice(4)).toEqual(["1", "no", "yes"]);
    expect(rows["2026-07"].slice(4)).toEqual(["0", "no", "no"]);
  });

  it("uses day as the first column when the range is shown by day", async () => {
    const stats = await readStatistics(db, parseRange(q("range=month"), TODAY), TODAY);
    const lines = statisticsCsv(stats).trimEnd().split("\n");
    expect(lines[0].startsWith("day,")).toBe(true);
    // Thirty days, and people and sites have records for all of them.
    expect(lines).toHaveLength(31);
  });
});
