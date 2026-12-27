/**
 * The objects an objects commit put in the site's sheet since its last publish.
 *
 * An upload and a save on the Objects page write objects.csv at once, before
 * any publish. The last publish's record names only what that publish wrote, so
 * an object added by such a commit and then removed from the Compositor is in
 * neither the record nor D1, and the Publish page would name no removal while
 * the published site still holds the object. The ids each such commit wrote are
 * kept beside the entity hashes that Publish compares with: on
 * `projects.publish_snapshot`, and on `projects.import_baseline`, which stands
 * in for it until the first publish. A publish writes a new snapshot without
 * them, since the sheet it commits is the one its hashes describe.
 *
 * A commit whose answer was lost, or whose action stopped before it recorded
 * anything, is found later by the completion of its operation record, and
 * `recordLandedOperation` brings the ids into line then.
 *
 * Each write changes the one key in a single statement, so it never puts back
 * the rest of a record that another writer has changed.
 *
 * @version v1.5.8-beta
 */

import { sql, type SQL } from "drizzle-orm";
import { projects } from "~/db/schema";
import type { getDb } from "~/lib/db.server";

type Db = ReturnType<typeof getDb>;
type RecordColumn = typeof projects.publish_snapshot | typeof projects.import_baseline;

/** Where the ids stand in both records. */
const IDS_PATH = "$.committed_object_ids";

/** The part of a stored record this module reads. */
export interface CommittedObjectIds {
  /** The object ids the last objects commit since the publish wrote; absent when there was none. */
  committed_object_ids?: string[];
}

/** `column` with its ids replaced by `ids`; a record that is absent or not JSON is left as it is. */
function withIds(column: RecordColumn, ids: SQL): SQL {
  return sql`CASE WHEN json_valid(${column}) THEN json_set(${column}, ${IDS_PATH}, json(${ids})) ELSE ${column} END`;
}

/** Record the ids an objects commit wrote to the sheet, in place of the last commit's. */
export async function recordCommittedObjectIds(db: Db, projectId: number, ids: readonly string[]): Promise<void> {
  const list = sql`${JSON.stringify(ids)}`;
  await db.run(sql`UPDATE projects SET
    publish_snapshot = ${withIds(projects.publish_snapshot, list)},
    import_baseline = ${withIds(projects.import_baseline, list)}
    WHERE id = ${projectId}`);
}

/**
 * Take an id a commit removed from the sheet out of the recorded ids, or put
 * its new id in its place after a rename. A record with no ids is left alone.
 */
export async function replaceCommittedObjectId(db: Db, projectId: number, id: string, renamedTo: string | null = null): Promise<void> {
  const next = (column: RecordColumn): SQL => sql`CASE WHEN json_valid(${column}) AND json_type(${column}, ${IDS_PATH}) = 'array'
    THEN json_set(${column}, ${IDS_PATH}, json((
      SELECT json_group_array(CASE WHEN value = ${id} THEN ${renamedTo} ELSE value END)
      FROM json_each(${column}, ${IDS_PATH}) WHERE value <> ${id} OR ${renamedTo} IS NOT NULL)))
    ELSE ${column} END`;
  await db.run(sql`UPDATE projects SET
    publish_snapshot = ${next(projects.publish_snapshot)},
    import_baseline = ${next(projects.import_baseline)}
    WHERE id = ${projectId}`);
}

/** Add ids to the recorded ones, starting the list where there is none. */
async function addCommittedObjectIds(db: Db, projectId: number, ids: readonly string[]): Promise<void> {
  const added = JSON.stringify(ids);
  const union = (column: RecordColumn): SQL => sql`(SELECT json_group_array(value) FROM (
    SELECT value FROM json_each(${column}, ${IDS_PATH}) UNION SELECT value FROM json_each(${added})))`;
  await db.run(sql`UPDATE projects SET
    publish_snapshot = ${withIds(projects.publish_snapshot, union(projects.publish_snapshot))},
    import_baseline = ${withIds(projects.import_baseline, union(projects.import_baseline))}
    WHERE id = ${projectId}`);
}

/**
 * Record what an operation completed from its record did to the sheet. An
 * operation with no parent made no commit: a removal from the Compositor alone
 * leaves its object in the sheet, so its id stays. `renames` pairs each new id
 * with the old one. Never throws: the operation is complete either way.
 */
export async function recordLandedOperation(
  db: Db,
  projectId: number,
  op: { id: number; kind: "register" | "remove" | "rename"; parent_sha: string | null },
  ids: readonly string[],
  renames: ReadonlyArray<{ from: string; to: string }>,
): Promise<void> {
  if (op.parent_sha === null || ids.length === 0) return;
  try {
    if (op.kind === "register") return await addCommittedObjectIds(db, projectId, ids);
    for (const id of ids) {
      if (op.kind === "remove") await replaceCommittedObjectId(db, projectId, id);
      else await replaceCommittedObjectId(db, projectId, renames.find((r) => r.to === id)?.from ?? id, id);
    }
  } catch (err) {
    console.error(`recordLandedOperation: operation ${op.id} of project ${projectId} is not in the committed ids`, err);
  }
}

/** `diff` with each recorded id that is neither current nor already named as removed added to its removals. */
export function withCommittedRemovals<T extends { object_id: string }>(
  diff: { new: T[]; modified: T[]; deleted: T[] },
  current: readonly T[],
  record: CommittedObjectIds | null | undefined,
  toDeleted: (id: string) => T,
): { new: T[]; modified: T[]; deleted: T[] } {
  const ids = record?.committed_object_ids;
  if (!Array.isArray(ids)) return diff;
  const known = new Set([...current, ...diff.deleted].map((o) => o.object_id));
  const removed = ids.filter((id) => !known.has(id));
  return removed.length === 0 ? diff : { ...diff, deleted: [...diff.deleted, ...removed.map(toDeleted)] };
}
