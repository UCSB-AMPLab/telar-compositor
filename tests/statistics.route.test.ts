/**
 * The statistics page and its CSV: what each loader returns to an
 * administrator, how many round trips the page costs, and that neither
 * answers anyone else.
 *
 * The loaders are called with the real in-memory database. The address-level
 * 404 for every other person is held by `admin-access.test.ts`, which reads
 * both routes from the route table.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, beforeEach } from "vitest";
import { RouterContextProvider } from "react-router";

import { adminContext } from "~/middleware/admin.server";
import { loader as pageLoader } from "~/routes/_admin.statistics";
import { loader as csvLoader } from "~/routes/_admin.statistics-csv";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";
import { countD1 } from "./helpers/d1-calls";

let memory: MemoryD1;

beforeEach(() => {
  memory = createMemoryD1();
  memory.raw.exec(`INSERT INTO stat_events (day, kind, ref) VALUES ('2026-04-02', 'person_joined', 'u1')`);
  memory.raw.exec(`INSERT INTO stat_days (day, person_ref, site_ref, items_edited, publishes) VALUES ('2026-09-02', 'u1', 's1', 1, 2)`);
});

function contextFor(db: D1Database, admin: boolean) {
  const context = new RouterContextProvider();
  (context as unknown as { cloudflare: unknown }).cloudflare = { env: { DB: db } };
  if (admin) context.set(adminContext, { id: 1, admin_since: "2026-01-01T00:00:00Z", deleted_at: null } as never);
  return context;
}

const args = (url: string, context: RouterContextProvider) =>
  ({ request: new Request(`https://compositor.test${url}`), context, params: {} }) as never;

async function refused(run: () => unknown): Promise<Response> {
  try {
    await run();
  } catch (thrown) {
    return thrown as Response;
  }
  throw new Error("answered");
}

describe("the statistics page loader", () => {
  it("reads the range in the address, in at most five round trips", async () => {
    const counted = countD1(asD1(memory));
    const result = (await pageLoader(args("/admin/statistics?range=dates&from=2026-03-01&to=2026-11-30", contextFor(counted.db, true)))) as {
      stats: { range: { key: string; to: string }; editors: { points: Array<{ label: string; value: number }> } };
    };
    expect(result.stats.range).toMatchObject({ key: "dates", to: "2026-11-30" });
    expect(result.stats.editors.points.find((p) => p.label === "2026-09")?.value).toBe(1);
    expect(counted.trips).toBeLessThanOrEqual(5);
  });

  it("falls back to everything for a range it cannot read", async () => {
    const result = (await pageLoader(args("/admin/statistics?range=dates&from=x", contextFor(asD1(memory), true)))) as {
      stats: { range: { key: string } };
    };
    expect(result.stats.range.key).toBe("all");
  });

  it("answers 404 when no administrator is set on the request", async () => {
    const got = await refused(() => pageLoader(args("/admin/statistics", contextFor(asD1(memory), false))));
    expect(got.status).toBe(404);
    expect(await got.text()).toBe("Not Found");
  });
});

describe("the statistics CSV loader", () => {
  it("serves the figures as a private, uncached attachment named for the range", async () => {
    const res = (await csvLoader(
      args("/admin/statistics.csv?range=dates&from=2026-03-01&to=2026-11-30", contextFor(asD1(memory), true)),
    )) as Response;
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="telar-statistics-2026-03-01-to-2026-11-30.csv"',
    );
    const lines = (await res.text()).trimEnd().split("\n");
    expect(lines[0]).toBe("month,new_people,new_sites,people_who_edited,publishes,publishes_recovered,period_complete");
    expect(lines.find((l) => l.startsWith("2026-04"))).toBe("2026-04,1,0,,,,yes");
    expect(lines.find((l) => l.startsWith("2026-09"))).toBe("2026-09,0,0,1,2,no,yes");
  });

  it("falls back to everything for a date that does not exist, as the page does", async () => {
    for (const from of ["2026-13-01", "2026-02-30"]) {
      const address = `?range=dates&from=${from}&to=2026-12-29`;
      const res = (await csvLoader(args(`/admin/statistics.csv${address}`, contextFor(asD1(memory), true)))) as Response;
      expect(res.headers.get("Content-Disposition")).toContain("telar-statistics-2026-03-01-to-");
      const { stats } = (await pageLoader(args(`/admin/statistics${address}`, contextFor(asD1(memory), true)))) as {
        stats: { range: { key: string } };
      };
      expect(stats.range.key).toBe("all");
    }
  });

  it("answers 404, with no file, when no administrator is set on the request", async () => {
    const got = await refused(() => csvLoader(args("/admin/statistics.csv", contextFor(asD1(memory), false))));
    expect(got.status).toBe(404);
    expect(got.headers.get("Content-Disposition")).toBeNull();
    expect(await got.text()).toBe("Not Found");
  });
});
