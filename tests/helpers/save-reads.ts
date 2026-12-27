/**
 * The save's read batch, for a fake D1 that answers one statement at a time.
 *
 * A save reads every row it compares against in one batch of SELECTs. The
 * fakes that record what a save writes hold ids and human keys, and answer
 * `all()` and `first()` per table; their `batch()` is the write batch the test
 * is about. `answerSaveReads` takes a batch of SELECTs out of its way and
 * answers it from those same per-table answers, so the fake's `batch()` still
 * runs, counts, holds or refuses the write batch alone.
 *
 * What the fake does not hold is left out of the row, and the save writes any
 * column missing from the row it read. So these fakes see every UPDATE a save
 * can build; which of them a save leaves out is asked of a real database, in
 * `tests/snapshot-d1-calls.test.ts`.
 *
 * @version v1.5.8-beta
 */

interface FakeStatement {
  bind(...args: unknown[]): FakeStatement;
  all(): Promise<{ results: Record<string, unknown>[] }>;
  first(): Promise<Record<string, unknown> | null>;
}

interface FakeDb {
  prepare(sql: string): unknown;
  batch(statements: never): Promise<unknown>;
}

type Rows = Record<string, unknown>[];

/** What a fake is asked of a top-level table: the ids and human keys it holds. */
const KEYS: Record<string, string> = {
  stories: "story_id", objects: "object_id", glossary_terms: "term_id", project_pages: "slug",
};

/** Answer batches of SELECTs from `db`'s own per-table answers; every other batch is `db`'s. */
export function answerSaveReads<T extends FakeDb>(db: T): T {
  const prepare = db.prepare.bind(db) as (sql: string) => FakeStatement;
  const batch = db.batch.bind(db);
  const reads = new WeakMap<object, { sql: string; statement: FakeStatement; projectId: unknown }>();

  const childRows = async (table: string, parentField: string, parents: Rows): Promise<Rows> => {
    const rows: Rows = [];
    for (const parent of parents) {
      const found = await prepare(`SELECT id FROM ${table} WHERE ${parentField} = ?`).bind(parent.id).all();
      rows.push(...(found.results ?? []).map((row) => ({ ...row, [parentField]: parent.id })));
    }
    return rows;
  };

  db.prepare = (sql: string) => {
    const statement = prepare(sql);
    if (!/^SELECT /.test(sql)) return statement;
    reads.set(statement, { sql, statement, projectId: undefined });
    const bind = statement.bind.bind(statement);
    statement.bind = (...args: unknown[]) => {
      const bound = bind(...args);
      reads.set(bound, { sql, statement: bound, projectId: args[0] });
      return bound;
    };
    return statement;
  };

  db.batch = (async (statements: object[]) => {
    const asked = statements.map((statement) => reads.get(statement));
    if (asked.length === 0 || asked.some((read) => read === undefined)) return batch(statements as never);
    const byTable = new Map<string, Rows>();
    const answers: Array<{ results: Rows; success: true }> = [];
    for (const { sql, statement, projectId } of asked as Array<NonNullable<(typeof asked)[number]>>) {
      const table = /\bFROM (\w+)/.exec(sql)![1];
      const single = {
        projects: "SELECT parent_project_id FROM projects WHERE id = ?",
        project_config: "SELECT id FROM project_config WHERE project_id = ?",
        project_landing: "SELECT id FROM project_landing WHERE project_id = ?",
      }[table];
      let rows: Rows;
      if (single) {
        const row = await prepare(single).bind(projectId).first();
        rows = row ? [row] : [];
      } else if (table === "steps") rows = await childRows("steps", "story_id", byTable.get("stories") ?? []);
      else if (table === "layers") rows = await childRows("layers", "step_id", byTable.get("steps") ?? []);
      else if (KEYS[table]) {
        const keys = await prepare(`SELECT id, ${KEYS[table]} FROM ${table} WHERE project_id = ?`).bind(projectId).all();
        rows = keys.results ?? [];
      } else rows = (await statement.all()).results ?? [];
      byTable.set(table, rows);
      answers.push({ results: rows, success: true });
    }
    return answers;
  }) as unknown as T["batch"];
  return db;
}
