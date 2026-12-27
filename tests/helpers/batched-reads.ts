/**
 * Send the reads of a library's `*Reads` function in one batch and build its
 * result, as a page's loader does within its own batch.
 *
 * @version v1.5.8-beta
 */
import { contributionRecordReads } from "~/lib/contributions.server";
import { getUserProjects, projectStatsReads } from "~/lib/membership.server";
import type { getDb } from "~/lib/db.server";
import type { MemberEditingTime } from "../../workers/contribution-metrics";

type Db = ReturnType<typeof getDb>;

export async function getUserProjectsWithStats(db: Db, userId: number) {
  const base = await getUserProjects(db, userId);
  if (base.length === 0) return [];
  const { reads, finish } = projectStatsReads(db, userId, base);
  return finish(...(await db.batch(reads)));
}

export async function getContributionRecord(db: Db, projectId: number, times?: readonly MemberEditingTime[]) {
  const { reads, finish } = contributionRecordReads(db, projectId, times);
  return finish(await db.batch(reads as [(typeof reads)[number], ...typeof reads]));
}
