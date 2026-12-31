/**
 * `/admin/load.json`: the System load reading for the page to reread. It
 * answers what the page's loader answers, is never kept, and is a 404 for
 * anyone who is not an administrator.
 *
 * @version v1.6.0-beta
 */

import { describe, expect, it } from "vitest";
import { loader as json } from "~/routes/_admin.load-json";
import { loader as page } from "~/routes/_admin.load";
import { adminContext } from "~/middleware/admin.server";
import type { LoadView } from "../workers/load-state";

const view: LoadView = {
  state: "busy", editing: 250, refused24h: 1, failedPublishes24h: 2, saveMs: 300, highestToday: 260,
  series: Array.from({ length: 144 }, (_, i) => ({ at: Date.UTC(2026, 11, 28, 9, 20) + i * 600_000, editing: i === 7 ? 24 : 0 })),
};
const LOAD = { idFromName: () => "id", get: () => ({ read: async () => view }) };
const administrator = { id: 1, admin_since: "2026-01-01T00:00:00Z", deleted_at: null };

const args = (user: unknown, url = "https://compositor.test/admin/load.json", init?: RequestInit) => ({
  request: new Request(url, init),
  context: { get: (key: unknown) => (key === adminContext ? user : null), cloudflare: { env: { LOAD } } },
}) as never;

describe("/admin/load.json", () => {
  it("answers what the page's loader answers, as JSON that is never kept", async () => {
    const res = (await json(args(administrator))) as Response;
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    const body = (await res.json()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const fromPage = await page(args(administrator, "https://compositor.test/admin/load"));
    expect(body.at).toBeGreaterThan(0);
    expect({ ...body, at: 0 }).toEqual({ ...fromPage, at: 0 });
    expect(body.load.hours).toHaveLength(24);
    expect(body.load.series).toBeUndefined();
  });

  it("labels the hours in the reader's language", async () => {
    const es = (await json(args(administrator, undefined, { headers: { Cookie: "lng=es", "Accept-Language": "es" } }))) as Response;
    const en = (await json(args(administrator))) as Response;
    const hour = async (r: Response) => ((await r.json()) as { load: { hours: Array<{ from: string }> } }).load.hours[2].from;
    expect(await hour(es)).not.toBe(await hour(en));
  });

  it("answers null figures and a time when the counter is absent", async () => {
    const context = { get: () => administrator, cloudflare: { env: {} } };
    const res = (await json({ request: new Request("https://compositor.test/admin/load.json"), context } as never)) as Response;
    expect((await res.json()) as object).toMatchObject({ load: null, at: expect.any(Number) });
  });

  it.each([["nobody", null], ["an author", { id: 2, admin_since: null, deleted_at: null }], ["a removed administrator", { id: 3, admin_since: "2026-01-01T00:00:00Z", deleted_at: "2026-02-01T00:00:00Z" }]])(
    "is a 404 for %s",
    async (_, user) => {
      let thrown: unknown;
      try { await json(args(user)); } catch (e) { thrown = e; }
      expect(thrown).toBeInstanceOf(Response);
      expect((thrown as Response).status).toBe(404);
    },
  );
});
