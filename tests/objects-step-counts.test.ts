/**
 * Pins the per-project scoping of object "used in N steps" counts.
 *
 * Regression: the objects loader counted step-references with a global
 * `GROUP BY object_id` across EVERY project, so a seeded object_id shared by
 * many projects (e.g. `telar-placeholder`) showed an inflated cross-project
 * total. The count must be scoped to the active project by joining steps to
 * their parent story and filtering on `stories.project_id`.
 *
 * @version v1.5.8-beta
 */

import { describe, it, expect } from "vitest";
import { objectStepCountQuery } from "~/lib/objects.server";
import { tallyStepObjects } from "~/lib/object-step-counts";

describe("objectStepCountQuery — per-project scoping", () => {
  it("joins steps to stories and filters on the active project_id", () => {
    const db = drizzleStub();
    const { sql, params } = objectStepCountQuery(db, 42).toSQL();
    // Scoped through the parent story, not a global GROUP BY.
    expect(sql).toContain("inner join");
    expect(sql).toContain("stories");
    expect(sql).toContain("project_id");
    expect(params).toContain(42);
  });
});

describe("tallyStepObjects — row mapping", () => {
  it("maps object_id -> count and skips null object_id rows", () => {
    const rows = [
      { object_id: "telar-placeholder", count: 3 },
      { object_id: null, count: 9 },
      { object_id: "burro", count: 1 },
    ];
    const counts = tallyStepObjects(
      rows.map((row) => ({ value: row.object_id, count: row.count })),
      [{ object_id: "telar-placeholder" }, { object_id: "burro" }],
      "1.7.0",
    );
    expect(counts).toEqual({ "telar-placeholder": 3, burro: 1 });
    expect(counts).not.toHaveProperty("null");
  });

  it("counts an object whose id names an Object.prototype property as a number", () => {
    const counts = tallyStepObjects(
      [{ value: "constructor", count: 1 }],
      [{ object_id: "constructor" }, { object_id: "toString" }],
      "1.8.0",
    );
    expect(counts.constructor).toBe(1);
    expect(Object.keys(counts)).toEqual(["constructor"]);
  });
});

/** A drizzle/d1 instance with no live binding — enough to build queries + toSQL(). */
function drizzleStub() {
  // Lazy import to keep the helper colocated with the test.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { drizzle } = require("drizzle-orm/d1");
  return drizzle({} as never);
}
