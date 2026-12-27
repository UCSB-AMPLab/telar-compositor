/**
 * What D1 holds for a project when a save starts, and whether an UPDATE the
 * save is about to queue would change any of it.
 *
 * `readSavedRows` takes everything a save compares against in one batch, so
 * one round trip answers for every table and the rows describe one moment.
 * Steps and layers are read by project, through joins, and grouped here by
 * their parent.
 *
 * An UPDATE is a list of `Assignment`s. Its SQL, its binds and the comparison
 * all come from that one list, so a column cannot be written without being
 * compared, nor compared under a rule the statement does not follow. A column
 * that is missing from the read compares as changed, unless the assignment
 * would leave the stored value standing. The time and contributor upserts are
 * not built from such a list: each states its own test beside its SQL.
 *
 * The comparison is with D1 and never with an earlier save: the platform
 * discards the object between events, so nothing it remembered would be there
 * to compare with, and a row somebody wrote directly takes the document's
 * value again.
 *
 * @version v1.5.8-beta
 */

import { renderedKey } from "./can-delete";
import type { TimeCredit } from "./contribution-metrics";

export type SavedRow = Record<string, unknown>;
type RowsById = ReadonlyMap<number, SavedRow>;

/**
 * What a table's rows yield about their human keys, indexed for its
 * consumers: orphan detection walks `ids`, while the dedupe keeper and the
 * stale-`_id` adopt branch ask `keyToId` which row owns a given human key.
 * `everyKey` is the same with the empty key too, which `keyToId` leaves out as
 * no key at all: objects(project_id, object_id) covers it, so a row holding
 * `""` blocks another from taking it, and the snapshot's writes under a UNIQUE
 * index ask `everyKey`.
 */
export interface EntityKeyIndex {
  ids: ReadonlySet<number>;
  keyToId: ReadonlyMap<string, number>;
  everyKey: ReadonlyMap<string, number>;
}

/** One top-level table: its rows, and the index of their keys. */
export interface SavedTable extends EntityKeyIndex {
  rows: RowsById;
}

/** Index rows read in id order by the human key each holds. */
export function indexEntityKeys(rows: readonly SavedRow[], keyField: string): EntityKeyIndex {
  const ids = new Set<number>();
  const everyKey = new Map<string, number>();
  for (const r of rows) {
    const id = r.id as number;
    ids.add(id);
    // Where D1 holds one key on several rows (glossary terms written before
    // migration 0072, and held terms, which the index leaves out), the
    // lowest id owns it, so the dedupe keeper names the same row every pass.
    const k = renderedKey(r[keyField] ?? "");
    if (!everyKey.has(k)) everyKey.set(k, id);
  }
  const keyToId = new Map([...everyKey].filter(([k]) => k !== ""));
  return { ids, keyToId, everyKey };
}

/** The columns each table's UPDATE writes, beside the row's id. */
const STORY_COLUMNS = [
  "story_id", "title", "subtitle", "byline", '"order"', "order_key", "private", "draft",
  "show_sections", "last_edited_by", "updated_at",
];
const STEP_COLUMNS = [
  "step_number", "order_key", "kind", "object_id", "x", "y", "zoom", "page", "question", "answer",
  "alt_text", "clip_start", "clip_end", "loop", "extra_columns", "last_edited_by", "updated_at",
];
const LAYER_COLUMNS = [
  "layer_number", "order_key", "title", "button_label", "content", "last_edited_by", "updated_at",
];
const OBJECT_COLUMNS = [
  "object_id", "title", "creator", "description", "alt_text", "source_url", "period", "year",
  "object_type", "subjects", "source", "credit", "thumbnail", "dimensions", "extra_columns",
  "featured", "image_available", "order_key", "course_project_id", "last_edited_by", "updated_at",
];
const TERM_COLUMNS = [
  "term_id", "title", "definition", "kind", "order_key", "last_edited_by", "updated_at",
];
const PAGE_COLUMNS = [
  "slug", "title", "body", "frontmatter", '"order"', "order_key", "last_edited_by", "updated_at",
];
const LANDING_COLUMNS = [
  "stories_heading", "stories_intro", "objects_heading", "objects_intro", "welcome_body",
];

/** The `projects` columns that say which document the row's blob holds. */
export interface SavedBase {
  yjs_generation: unknown;
  yjs_seq: unknown;
  yjs_write: unknown;
  has_blob: number;
  parent_project_id: number | null;
}

export interface SavedRows {
  /** Undefined when the project row is gone. */
  base: SavedBase | undefined;
  /** Every row the project has: nothing makes `project_id` unique in either table. */
  config: SavedRow[];
  landing: SavedRow[];
  stories: SavedTable;
  /** Steps by story id, and layers by step id; a parent with none has no entry. */
  steps: ReadonlyMap<number, RowsById>;
  layers: ReadonlyMap<number, RowsById>;
  objects: SavedTable;
  glossary: SavedTable;
  pages: SavedTable;
  /** Each member's `contributions`, by user. */
  contributions: ReadonlyMap<number, string | null>;
  editingTime: ReadonlyMap<number, SavedRow>;
  /** `entity_contributors` by `contributorKey`; empty unless they were asked for. */
  contributors: ReadonlyMap<string, SavedRow>;
}

/**
 * Whether the row holds the document at `seq` already, so that writing its
 * blob again would change nothing.
 *
 * Every change to an open document takes the next sequence of its generation,
 * and each blob is tagged with the generation and sequence it encodes, so
 * equal tags name the same document. The revision is compared as well: only
 * the instance that claimed the row moves it, so a row at another revision is
 * another instance's, and the write goes ahead to be refused by the fence.
 */
export function holdsDocument(
  base: SavedBase | undefined,
  generation: number,
  seq: number,
  revision: number,
): boolean {
  return base !== undefined
    && base.yjs_generation === generation
    && base.yjs_seq === seq
    && base.yjs_write === revision
    && base.has_blob === 1;
}

/** The rows of `parent`'s children, or none. */
export function childRows(byParent: ReadonlyMap<number, RowsById>, parent: number): RowsById {
  return byParent.get(parent) ?? new Map();
}

export function contributorKey(kind: string, entityId: number, userId: number): string {
  return `${kind}:${entityId}:${userId}`;
}

/**
 * Read, in one round trip, every row a save compares against.
 *
 * `withContributors` asks for `entity_contributors`, which only a save with
 * edits to credit reads: it grows with every person and every entity.
 */
export async function readSavedRows(
  db: D1Database,
  projectId: number,
  configColumns: readonly string[],
  withContributors: boolean,
): Promise<SavedRows> {
  const ofProject = (table: string, columns: readonly string[]) =>
    db.prepare(`SELECT ${columns.join(", ")} FROM ${table} WHERE project_id = ?`).bind(projectId);
  const inIdOrder = (table: string, columns: readonly string[]) =>
    db.prepare(`SELECT id, ${columns.join(", ")} FROM ${table} WHERE project_id = ? ORDER BY id`).bind(projectId);
  const column = (alias: string) => (name: string) => `${alias}.${name}`;

  const results = await db.batch<SavedRow>([
    db.prepare(
      "SELECT yjs_generation, yjs_seq, yjs_write, yjs_state IS NOT NULL AS has_blob, parent_project_id " +
      "FROM projects WHERE id = ?",
    ).bind(projectId),
    ofProject("project_config", configColumns),
    ofProject("project_landing", LANDING_COLUMNS),
    inIdOrder("stories", STORY_COLUMNS),
    db.prepare(
      `SELECT st.id, st.story_id, ${STEP_COLUMNS.map(column("st")).join(", ")} ` +
      "FROM steps st INNER JOIN stories s ON st.story_id = s.id WHERE s.project_id = ?",
    ).bind(projectId),
    db.prepare(
      `SELECT l.id, l.step_id, ${LAYER_COLUMNS.map(column("l")).join(", ")} ` +
      "FROM layers l INNER JOIN steps st ON l.step_id = st.id " +
      "INNER JOIN stories s ON st.story_id = s.id WHERE s.project_id = ?",
    ).bind(projectId),
    inIdOrder("objects", OBJECT_COLUMNS),
    inIdOrder("glossary_terms", TERM_COLUMNS),
    inIdOrder("project_pages", PAGE_COLUMNS),
    ofProject("project_members", ["user_id", "contributions"]),
    ofProject("member_editing_time", ["user_id", "last_change_at", "last_write_at"]),
    ...(withContributors
      ? [ofProject("entity_contributors", [
          "entity_kind", "entity_id", "user_id", "first_edit_at", "last_edit_at", "basis",
        ])]
      : []),
  ]);
  const [base, config, landing, stories, steps, layers, objects, glossary, pages, members, times, contributors] =
    results.map((result) => result.results);

  return {
    base: base[0] as unknown as SavedBase | undefined,
    config,
    landing,
    stories: savedTable(stories, "story_id"),
    steps: byParent(steps, "story_id"),
    layers: byParent(layers, "step_id"),
    objects: savedTable(objects, "object_id"),
    glossary: savedTable(glossary, "term_id"),
    pages: savedTable(pages, "slug"),
    contributions: new Map(members.map((r) => [r.user_id as number, r.contributions as string | null])),
    editingTime: new Map(times.map((r) => [r.user_id as number, r])),
    contributors: new Map((contributors ?? []).map((r) => [
      contributorKey(r.entity_kind as string, r.entity_id as number, r.user_id as number), r,
    ])),
  };
}

function savedTable(rows: SavedRow[], keyField: string): SavedTable {
  return { ...indexEntityKeys(rows, keyField), rows: new Map(rows.map((r) => [r.id as number, r])) };
}

function byParent(rows: SavedRow[], parentField: string): Map<number, Map<number, SavedRow>> {
  const grouped = new Map<number, Map<number, SavedRow>>();
  for (const row of rows) {
    const parent = row[parentField] as number;
    const siblings = grouped.get(parent) ?? new Map<number, SavedRow>();
    siblings.set(row.id as number, row);
    grouped.set(parent, siblings);
  }
  return grouped;
}

/**
 * One assignment of an UPDATE's SET list, with the one value it binds and
 * whether, over a row holding `stored`, it would leave the column as it is.
 */
export interface Assignment {
  column: string;
  sql: string;
  value: unknown;
  leaves: (stored: unknown) => boolean;
}

/** `column = ?`. */
export function writes(column: string, value: unknown): Assignment {
  // `order` is an SQL keyword.
  const name = column === "order" ? '"order"' : column;
  return { column, sql: `${name} = ?`, value, leaves: (stored) => stored === value };
}

/** `column = COALESCE(?, column)`: a null bind leaves what D1 holds. */
export function writesUnlessNull(column: string, value: unknown): Assignment {
  return {
    column,
    sql: `${column} = COALESCE(?, ${column})`,
    value,
    leaves: (stored) => value === null || stored === value,
  };
}

/** Whether every assignment would leave `row` as it is. */
export function leavesRow(assignments: readonly Assignment[], row: SavedRow): boolean {
  return assignments.every((a) => a.leaves(row[a.column]));
}

/**
 * Whether adding `credit` to a person's stored time would change nothing: no
 * whole second is owed, and neither stamp is later than the stored one.
 */
export function timeCreditStands(credit: TimeCredit, row: SavedRow | undefined): boolean {
  return row !== undefined
    && credit.editingSeconds === 0
    && credit.writingSeconds === 0
    && !isLater(credit.lastChangeAt, row.last_change_at)
    && !isLater(credit.lastWriteAt, row.last_write_at);
}

/**
 * Whether a contributor's row already covers the edits from `first` to
 * `last`, as an observation, with no words left to add.
 */
export function contributionStands(
  edits: { first: string; last: string; words: number | null },
  row: SavedRow | undefined,
): boolean {
  return row !== undefined
    && edits.words === null
    && row.basis === null
    && typeof row.first_edit_at === "string"
    && row.first_edit_at <= edits.first
    && !isLater(edits.last, row.last_edit_at);
}

function isLater(stamp: string | null, stored: unknown): boolean {
  return stamp !== null && !(typeof stored === "string" && stored >= stamp);
}
