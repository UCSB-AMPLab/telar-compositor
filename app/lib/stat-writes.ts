/**
 * This module builds the statements that write the permanent counts.
 *
 * The app and the collaboration object both write `stat_days` and
 * `stat_events`, so everything here works from an id and a database handle and
 * imports neither the app's services nor the workers' runtime. Every function
 * answers with a statement for the caller's own batch: an event is committed
 * with the change it describes, and never without it.
 *
 * A deletion replaces the reference of the person or the site with a random
 * value, one for each table. Within `stat_days` it is the same value on every
 * row, which keeps the number of distinct people exact. The two tables never
 * share one: `person_joined` rows stand in the order of the accounts, and a
 * deleted account keeps its row, so a value found there could be matched to its
 * person and would lead on to the days they worked. For the same reason the
 * event that says a deletion happened carries a third value, since the account
 * also keeps the time it was deleted.
 *
 * @version v1.6.0-beta
 */

import { eq, sql, type SQL } from "drizzle-orm";
import { stat_days, stat_events } from "~/db/schema";
import type { getDb } from "~/lib/db.server";
import { personRef, randomRef, siteRef, statDay, type StatKind } from "~/lib/stat-refs";

type StatDb = Pick<ReturnType<typeof getDb>, "insert" | "update">;

/** What one person did on one site in one UTC day. An amount left out is 0. */
export interface DayAmounts {
  edited?: number;
  added?: number;
  publishes?: number;
  syncs?: number;
}

/** Every column in the table's order, which is how an insert from a select names them. */
const DAY_COLUMNS = "id, day, person_ref, site_ref, items_edited, items_added, publishes, syncs, recovered";

/** What follows the column list, for both forms of the statement below. */
const ADD_TO_DAY = `SELECT NULL, ?, ?, ?, ?, ?, ?, ?, 0
    WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL)
      AND EXISTS (SELECT 1 FROM projects WHERE id = ?)
    ON CONFLICT (day, person_ref, site_ref, recovered) DO UPDATE SET
      items_edited = items_edited + excluded.items_edited,
      items_added = items_added + excluded.items_added,
      publishes = publishes + excluded.publishes,
      syncs = syncs + excluded.syncs`;

/**
 * Add to a person's counts for a site and a day. It writes nothing once the
 * account or the site is deleted, so a write that arrives late cannot put back
 * a reference the deletion removed.
 */
export function statDaySql(): string {
  return `INSERT INTO stat_days (${DAY_COLUMNS}) ${ADD_TO_DAY}`;
}

/** The values `statDaySql` takes, in its order. */
export function statDayBinds(
  day: string,
  userId: number,
  projectId: number,
  amounts: DayAmounts,
): Array<string | number> {
  const { edited = 0, added = 0, publishes = 0, syncs = 0 } = amounts;
  return [day, personRef(userId), siteRef(projectId), edited, added, publishes, syncs, userId, projectId];
}

/**
 * The same statement for a drizzle batch, which takes a query builder and not
 * raw SQL with values.
 */
export function countDay(db: StatDb, ...args: Parameters<typeof statDayBinds>) {
  const binds = statDayBinds(...args);
  const parts = ADD_TO_DAY.split("?").map((part, i) =>
    i < binds.length ? sql`${sql.raw(part)}${binds[i]}` : sql.raw(part));
  return db.insert(stat_days).select(sql.join(parts));
}

/**
 * Record one event today. `when` is the condition of the change the event
 * describes; the statement goes before that change in the batch, while the
 * condition still answers for it.
 */
export function statEvent(db: StatDb, kind: StatKind | SQL, ref: string | SQL, when: SQL = sql`1`) {
  return db.insert(stat_events).select(sql`SELECT NULL, ${eventDay()}, ${kind}, ${ref} WHERE ${when}`);
}

/** The person whose row this batch has just inserted. Goes after the insert. */
export function personJoined(db: StatDb, githubId: number) {
  return statEvent(db, "person_joined", sql`(SELECT 'u' || id FROM users WHERE github_id = ${githubId})`);
}

/** A site or course whose import finished; nothing if it is already gone. */
export function siteCreated(db: StatDb, projectId: number) {
  return statEvent(db, byProjectKind(projectId, "course_created", "site_created"), siteRef(projectId), projectHolds(projectId));
}

/** A site joining a course. Goes before the update that sets its parent. */
export function siteEnrolled(db: StatDb, projectId: number) {
  return statEvent(db, "site_enrolled", siteRef(projectId), projectHolds(projectId, sql`parent_project_id IS NULL`));
}

/** A site leaving a course. Goes before the update that clears its parent. */
export function siteLeftCourse(db: StatDb, projectId: number, courseProjectId: number) {
  return statEvent(db, "site_left_course", siteRef(projectId), projectHolds(projectId, sql`parent_project_id = ${courseProjectId}`));
}

/** Everything an account's deletion writes. Goes before the row is marked deleted. */
export function personDeleted(db: StatDb, userId: number) {
  return [
    statEvent(db, "person_deleted", randomRef(), sql`EXISTS (SELECT 1 FROM users WHERE id = ${userId} AND deleted_at IS NULL)`),
    ...forgetPersonCounts(db, userId),
  ] as const;
}

/**
 * Everything a site's or a course's deletion writes. Goes before its row is
 * deleted. A site still attached to a course being deleted leaves it here,
 * because the foreign key clears its parent with no other statement.
 */
export function siteDeleted(db: StatDb, projectId: number) {
  return [
    db.insert(stat_events).select(
      sql`SELECT NULL, ${eventDay()}, 'site_left_course', 's' || id FROM projects WHERE parent_project_id = ${projectId}`,
    ),
    statEvent(db, byProjectKind(projectId, "course_deleted", "site_deleted"), randomRef(), projectHolds(projectId)),
    ...forgetSiteCounts(db, projectId),
  ] as const;
}

/** Replace a person's reference with a random value, a different one in each table. */
export function forgetPersonCounts(db: StatDb, userId: number) {
  return [
    db.update(stat_days).set({ person_ref: randomRef() }).where(eq(stat_days.person_ref, personRef(userId))),
    db.update(stat_events).set({ ref: randomRef() }).where(eq(stat_events.ref, personRef(userId))),
  ] as const;
}

/** Replace a site's reference with a random value, a different one in each table. */
export function forgetSiteCounts(db: StatDb, projectId: number) {
  return [
    db.update(stat_days).set({ site_ref: randomRef() }).where(eq(stat_days.site_ref, siteRef(projectId))),
    db.update(stat_events).set({ ref: randomRef() }).where(eq(stat_events.ref, siteRef(projectId))),
  ] as const;
}

const eventDay = (): string => statDay(new Date().toISOString());

const projectHolds = (projectId: number, and: SQL = sql`1`): SQL =>
  sql`EXISTS (SELECT 1 FROM projects WHERE id = ${projectId} AND ${and})`;

const byProjectKind = (projectId: number, course: StatKind, site: StatKind): SQL =>
  sql`(SELECT CASE kind WHEN 'course' THEN ${course} ELSE ${site} END FROM projects WHERE id = ${projectId})`;
