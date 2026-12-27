/**
 * This suite pins the indexes behind the lookups every page opening makes: a
 * person's memberships, and a site's settings and homepage rows. It asks SQLite
 * for the plan rather than reading the migration, so an index that exists and
 * is not used fails here.
 *
 * @version v1.5.8-beta
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";

let memory: MemoryD1;
beforeEach(() => {
  memory = createMemoryD1();
});
afterEach(() => memory.close());

describe("lookups served by an index", () => {
  it.each([
    ["project_members", "user_id", "project_members_user"],
    ["project_config", "project_id", "project_config_project"],
    ["project_landing", "project_id", "project_landing_project"],
  ])("%s by %s", (table, column, index) => {
    const plan = memory.raw
      .prepare(`EXPLAIN QUERY PLAN SELECT * FROM ${table} WHERE ${column} = 1`)
      .all() as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join("\n")).toContain(`USING INDEX ${index}`);
  });
});
