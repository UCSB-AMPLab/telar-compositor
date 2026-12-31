/**
 * The permanent counts: what adds to them, what never does, and what a refused
 * write to them leaves standing.
 *
 * Edits run through the collaboration object over the repository's own
 * migrations, and the app's writers run on the same in-memory database, so each
 * case reads the rows `stat_days` and `stat_events` hold afterwards. The clock
 * is moved by hand, since a day in UTC is what a count belongs to.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import * as Y from "yjs";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} },
}));
const { SITE_CONFIG } = vi.hoisted(() => ({ SITE_CONFIG: 'title: "Site"\ntelar:\n  version: "1.0.0"\n' }));
vi.mock("~/lib/github.server", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getDefaultBranchHead: vi.fn(async () => ({ name: "main", oid: "import-head" })),
  getRepoTree: vi.fn(async () => ({ tree: [{ path: "_config.yml", type: "blob", sha: "c", mode: "100644" }], truncated: false })),
  getFileContent: vi.fn(async (_t: string, _o: string, _r: string, path: string) =>
    path === "_config.yml" ? SITE_CONFIG : null),
  getFileAtRef: vi.fn(async (_t: string, _o: string, _r: string, path: string) =>
    path === "_config.yml" ? { status: "ok", content: SITE_CONFIG } : { status: "absent" }),
  getSubtreeOids: vi.fn(async () => ({ ok: true, at: () => ({ kind: "absent" }) })),
}));
vi.mock("~/lib/auth.server", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  exchangeCodeForTokens: vi.fn(async () => ({
    access_token: "a", refresh_token: "r", expires_in: 100, refresh_token_expires_in: 100,
  })),
  fetchGitHubUser: vi.fn(async () => ({ id: 77, login: "new", name: "New", email: null })),
}));

import * as schema from "~/db/schema";
import { activity_log, projects } from "~/db/schema";
import { recordActivity } from "~/lib/activity.server";
import { detachChildFromCourse } from "~/lib/course-membership.server";
import { deleteProjectCascade, importRepo } from "~/lib/import.server";
import { redeemForSite } from "~/lib/join-codes.server";
import { unlinkProjectCascade } from "~/lib/project-unlink.server";
import { createStateCookieStorage } from "~/lib/session.server";
import { userContext } from "~/middleware/auth.server";
import { loader as callbackLoader } from "~/routes/_auth.callback";
import { action as accountAction } from "~/routes/_app.account";
import { DayCounts } from "../workers/day-counts";
import { signInternalMarker } from "../workers/auth";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { ANA, COURSE_ID, LUZ, SITE_ID, mapWhere, mapsOf, newMap, openSite, seedSite, SMALL_SITE, type } from "./helpers/live-site";
import { refuseStatement } from "./helpers/refuse-statement";

const DAY_1 = "2026-12-29";
const DAY_2 = "2026-12-30";
const NOON = `${DAY_1}T12:00:00.000Z`;
const HALF_A_MINUTE_ON = `${DAY_1}T12:00:30.000Z`;
const LAST_SECOND = `${DAY_1}T23:59:59.000Z`;
const NEXT_MORNING = `${DAY_2}T08:00:00.000Z`;

const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(NOON);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface DayRow { day: string; person: string; site: string; edited: number; added: number; publishes: number; syncs: number }

const days = (memory: MemoryD1): DayRow[] =>
  (memory.raw.prepare(
    `SELECT day, person_ref AS person, site_ref AS site, items_edited AS edited, items_added AS added, publishes, syncs
       FROM stat_days ORDER BY day, person_ref, site_ref`,
  ).all() as unknown as DayRow[]).map((row) => ({ ...row }));
const row = (day: string, user: number, counts: Partial<DayRow>): DayRow =>
  ({ day, person: `u${user}`, site: `s${SITE_ID}`, edited: 0, added: 0, publishes: 0, syncs: 0, ...counts });
const events = (memory: MemoryD1) =>
  (memory.raw.prepare("SELECT day, kind, ref FROM stat_events ORDER BY id").all() as Array<{ day: string; kind: string; ref: string }>)
    .map((e) => ({ ...e }));

const entries = (memory: MemoryD1) =>
  (memory.raw.prepare("SELECT actor_user_id, entity_id, counted FROM activity_log ORDER BY id").all() as Array<Record<string, unknown>>)
    .map((e) => [e.actor_user_id, e.entity_id, e.counted]);

const typeInStory = (n: number) => (doc: Y.Doc) => type(mapWhere(doc, "stories", "_id", n), "title", "x");
const NEW_TERM = "6f1f0c0a-3b1e-4c55-9d0a-2f8f3f6f4b11";
const addTerm = (doc: Y.Doc) => {
  doc.getArray<Y.Map<unknown>>("glossary").push([
    newMap({ _id: null, _temp_id: NEW_TERM, term_id: "loom", order_key: "z1" }, { title: "Loom", definition: "" }),
  ]);
};
const typeInTerm = (doc: Y.Doc) => type(mapWhere(doc, "glossary", "_temp_id", NEW_TERM), "definition", "x");

/** A database that holds the next batch naming `stat_days` until released, then fails or runs it. */
function held() {
  let release!: (fail: boolean) => void;
  const answer = new Promise<boolean>((resolve) => { release = resolve; });
  let reach!: () => void;
  const reached = new Promise<void>((resolve) => { reach = resolve; });
  let armed = false;
  const sqls = new WeakMap<object, string>();
  const wrap = (d1: D1Database): D1Database => ({
    prepare: (sql: string) => {
      const base = d1.prepare(sql);
      const bind = base.bind.bind(base);
      base.bind = ((...args: unknown[]) => { const bound = bind(...args); sqls.set(bound, sql); return bound; }) as never;
      return base;
    },
    batch: async (statements: D1PreparedStatement[]) => {
      if (armed && statements.some((s) => /stat_days/.test(sqls.get(s) ?? ""))) {
        armed = false;
        reach();
        if (await answer) throw new Error("D1_ERROR: network");
      }
      return d1.batch(statements);
    },
  }) as unknown as D1Database;
  return { wrap, reached, arm: () => { armed = true; }, release: (fail: boolean) => release(fail) };
}

describe("the days an editor's work adds to", () => {
  it("counts an item once however many times it changes that day", async () => {
    const site = await openSite();
    await site.edit(ANA, typeInStory(1));
    await site.edit(ANA, typeInStory(1));
    await site.save();
    await site.edit(ANA, typeInStory(1));
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 })]);
    await site.edit(ANA, typeInStory(2));
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 2 })]);
  });

  it("counts an item once when its address changes that day", async () => {
    const site = await openSite();
    await site.edit(ANA, typeInStory(1));
    await site.edit(ANA, (doc) => mapWhere(doc, "stories", "_id", 1).set("story_id", "renamed"));
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 })]);
  });

  it("counts the settings once however many of them change", async () => {
    const site = await openSite();
    await site.edit(ANA, (doc) => doc.getMap("config").set("lang", "es"));
    await site.edit(ANA, (doc) => doc.getMap("config").set("author", "Ana"));
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 })]);
  });

  it("counts it again the next day while the object stays open", async () => {
    const site = await openSite();
    await site.edit(ANA, typeInStory(1));
    at(NEXT_MORNING);
    await site.edit(ANA, typeInStory(1));
    await site.edit(ANA, typeInStory(1));
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 }), row(DAY_2, ANA, { edited: 1 })]);
  });

  it("does not count yesterday's other items on today's first edit", async () => {
    const site = await openSite();
    for (const n of [1, 2, 3]) await site.edit(ANA, typeInStory(n));
    at(NEXT_MORNING);
    await site.edit(ANA, typeInStory(1));
    await site.save();
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 3 }), row(DAY_2, ANA, { edited: 1 })]);
  });

  it("counts a new item as added once, and as edited on later days", async () => {
    const site = await openSite();
    await site.edit(ANA, addTerm);
    await site.edit(ANA, typeInTerm);
    // The save gives the term its row, so its address in the document changes.
    await site.save();
    expect(mapWhere(site.doc(), "glossary", "_temp_id", NEW_TERM).get("_id")).toBeTypeOf("number");
    await site.edit(ANA, typeInTerm);
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { added: 1 })]);
    at(NEXT_MORNING);
    await site.edit(ANA, typeInTerm);
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { added: 1 }), row(DAY_2, ANA, { edited: 1 })]);
  });

  it("counts a new item no save has given a row as edited on the second day", async () => {
    const site = await openSite();
    await site.edit(ANA, addTerm);
    await site.edit(ANA, typeInTerm);
    at(NEXT_MORNING);
    await site.edit(ANA, typeInTerm);
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { added: 1 }), row(DAY_2, ANA, { edited: 1 })]);
  });

  it("counts one new item as added for the first person in it and as edited for the next", async () => {
    const site = await openSite();
    await site.edit(LUZ, addTerm);
    await site.edit(LUZ, typeInTerm);
    await site.edit(ANA, typeInTerm);
    await site.edit(LUZ, typeInTerm);
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 }), row(DAY_1, LUZ, { added: 1 })]);
  });

  it("counts an item once for each person when both change it at the same time", async () => {
    const site = await openSite();
    await Promise.all([ANA, LUZ, ANA, LUZ].map((user) => site.edit(user, typeInStory(1))));
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 }), row(DAY_1, LUZ, { edited: 1 })]);
  });
});

describe("a refused write to the counts", () => {
  it("leaves edit, save, and publish working", async () => {
    const refusal = refuseStatement(/stat_days/, Infinity);
    const site = await openSite(SMALL_SITE, { wrap: refusal.wrap });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    refusal.arm();
    await site.edit(ANA, typeInStory(1));
    await site.save();
    await recordActivity(drizzle(site.d1.db, { schema }) as never,
      { projectId: SITE_ID, actorUserId: ANA, verb: "published", entityType: "site" });
    expect(site.memory.raw.prepare("SELECT title FROM stories WHERE id = 1").get()).toEqual({ title: "Story 1x" });
    expect(site.memory.raw.prepare("SELECT verb, entity_id FROM activity_log").all().map((r) => ({ ...r })))
      .toEqual([{ verb: "edited", entity_id: "story-1" }]);
    await site.settled();
    expect(days(site.memory)).toEqual([]);
    expect(logged).toHaveBeenCalled();
  });

  it("is tried again by an edit half a minute later, with the item it held, and not before", async () => {
    const refusal = refuseStatement(/stat_days/);
    const site = await openSite(SMALL_SITE, { wrap: refusal.wrap });
    vi.spyOn(console, "error").mockImplementation(() => {});
    refusal.arm();
    await site.edit(ANA, typeInStory(1));
    expect(days(site.memory)).toEqual([]);

    // The feed goes through meanwhile.
    at(`${DAY_1}T12:00:29.999Z`);
    site.d1.reset();
    await site.edit(LUZ, typeInStory(2));
    expect(site.d1.calls.flatMap((c) => c.statements).filter((sql) => /stat_/.test(sql))).toEqual([]);
    expect(entries(site.memory)).toEqual([[ANA, "story-1", 1], [LUZ, "story-2", 1]]);
    expect(days(site.memory)).toEqual([]);

    at(HALF_A_MINUTE_ON);
    await site.edit(LUZ, typeInStory(3));
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 }), row(DAY_1, LUZ, { edited: 2 })]);
    expect(entries(site.memory)).toEqual([[ANA, "story-1", 1], [LUZ, "story-2", 1], [LUZ, "story-3", 1]]);
  });

  it("keeps what it held when a statement cannot even be built", async () => {
    let broken = false;
    const site = await openSite(SMALL_SITE, { wrap: (d1) => ({
      prepare: (sql: string) => {
        if (broken && /stat_days/.test(sql)) throw new Error("cannot prepare");
        return d1.prepare(sql);
      },
      batch: (statements: D1PreparedStatement[]) => d1.batch(statements),
    }) as unknown as D1Database });
    vi.spyOn(console, "error").mockImplementation(() => {});
    broken = true;
    await expect(site.edit(ANA, typeInStory(1))).resolves.toBeUndefined();
    broken = false;
    await site.save();
    await site.settled();
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 })]);
  });

  it("reads each collection once to count several hundred items changed together", async () => {
    const refusal = refuseStatement(/stat_days/);
    const site = await openSite({ ...SMALL_SITE, terms: 600 }, { wrap: refusal.wrap });
    vi.spyOn(console, "error").mockImplementation(() => {});
    refusal.arm();
    await site.edit(ANA, (doc) => { for (const term of mapsOf(doc, "glossary")) type(term, "definition", "x"); });
    expect(days(site.memory)).toEqual([]);

    const last = mapsOf(site.doc(), "glossary")[599];
    const read = vi.spyOn(last, "get");
    const { dayCounts } = site.instance() as unknown as { dayCounts: DayCounts };
    const counts = dayCounts.statements(asD1(site.memory), site.doc(), SITE_ID);
    expect(counts.statements).toHaveLength(1);
    expect(read.mock.calls.filter(([key]) => key === "_id")).toHaveLength(1);
    read.mockRestore();
    counts.undo();

    await site.save();
    await site.settled();
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 600 })]);
  });

  it("holds up no save, publish, or edit while the database is slow to take it", async () => {
    const refusal = refuseStatement(/stat_days/);
    const gate = held();
    const site = await openSite(SMALL_SITE, { wrap: (d1) => refusal.wrap(gate.wrap(d1)) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    refusal.arm();
    await site.edit(ANA, typeInStory(1));
    gate.arm();
    site.d1.reset();
    await site.save();
    await gate.reached;
    expect((site.instance() as unknown as { isSnapshotting: boolean }).isSnapshotting).toBe(false);

    const { sigHex, timestamp } = await signInternalMarker(SITE_ID, "test-session-secret", "snapshot");
    const answer = await site.instance().fetch(new Request("https://internal/snapshot", {
      method: "POST",
      headers: { "X-Internal-Auth": sigHex, "X-Internal-Timestamp": String(timestamp), "X-Internal-Project": String(SITE_ID) },
    }));
    expect(answer.status).toBe(200);
    await site.edit(LUZ, typeInStory(2));
    await site.save();
    expect(site.memory.raw.prepare("SELECT title FROM stories WHERE id = 2").get()).toEqual({ title: "Story 2x" });
    // One batch of counts is out, however many saves have run since.
    expect(site.d1.calls.filter((c) => c.statements.some((sql) => /stat_days/.test(sql)))).toHaveLength(1);
    expect(days(site.memory)).toEqual([]);

    gate.release(false);
    await site.settled();
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 }), row(DAY_1, LUZ, { edited: 1 })]);
    expect(entries(site.memory)).toEqual([[ANA, "story-1", 1], [LUZ, "story-2", 1]]);
  });

  it("is made up by the save, on the day of the edit, after midnight", async () => {
    const refusal = refuseStatement(/stat_days/);
    const site = await openSite(SMALL_SITE, { wrap: refusal.wrap });
    vi.spyOn(console, "error").mockImplementation(() => {});
    at(LAST_SECOND);
    refusal.arm();
    await site.edit(ANA, typeInStory(1));
    at(NEXT_MORNING);
    await site.save();
    await site.settled();
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 })]);
    await site.edit(ANA, typeInStory(1));
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 }), row(DAY_2, ANA, { edited: 1 })]);
  });

  it("the save batch holds no statistics statement", async () => {
    const refusal = refuseStatement(/stat_days/);
    const site = await openSite(SMALL_SITE, { wrap: refusal.wrap });
    vi.spyOn(console, "error").mockImplementation(() => {});
    refusal.arm();
    await site.edit(ANA, typeInStory(1));
    site.d1.reset();
    await site.save();
    await site.settled();
    const carrying = site.d1.calls.filter((c) => c.statements.some((s) => /stat_/.test(s)));
    expect(carrying).toHaveLength(1);
    expect(carrying[0].statements.map((s) => s.trim().split(/\s+/).slice(0, 3).join(" ")))
      .toEqual(["INSERT INTO stat_days"]);
    const saved = site.d1.calls.findIndex((c) => c.statements.some((s) => /yjs_write_guard/.test(s)));
    expect(saved).toBeGreaterThanOrEqual(0);
    expect(site.d1.calls.indexOf(carrying[0])).toBeGreaterThan(saved);
  });

  it("a save that fails sends no counts, and the next one does", async () => {
    const counts = refuseStatement(/stat_days/);
    const rows = refuseStatement(/^INSERT INTO yjs_write_guard/);
    const site = await openSite(SMALL_SITE, { wrap: (d1) => rows.wrap(counts.wrap(d1)) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    counts.arm();
    await site.edit(ANA, typeInStory(1));
    rows.arm();
    await site.save().catch(() => undefined);
    await site.settled();
    expect(days(site.memory)).toEqual([]);
    await site.save();
    await site.settled();
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 })]);
  });
});

describe("credit the object gives up", () => {
  it("is not counted later, when a document that could not be trusted drops it", async () => {
    const refusal = refuseStatement(/stat_days/);
    const site = await openSite(SMALL_SITE, { wrap: refusal.wrap });
    vi.spyOn(console, "error").mockImplementation(() => {});
    refusal.arm();
    await site.edit(ANA, typeInStory(1));
    (site.instance() as unknown as { abandonAttribution(): void }).abandonAttribution();
    at(HALF_A_MINUTE_ON);
    await site.edit(LUZ, typeInStory(2));
    expect(days(site.memory)).toEqual([row(DAY_1, LUZ, { edited: 1 })]);
  });

  it("does not come back when a write that was out at the time fails", async () => {
    const site = await openSite();
    const counts = new DayCounts();
    counts.touch(ANA, "stories:1:title");
    const out = counts.statements(asD1(site.memory), site.doc(), SITE_ID);
    expect(out.statements).toHaveLength(1);
    counts.abandon();
    out.undo();
    expect(counts.statements(asD1(site.memory), site.doc(), SITE_ID).statements).toEqual([]);
  });
});

describe("a day that changes while a write is out", () => {
  it.each([[false], [true]])("counts each day once, whether the first write fails or not (fails: %s)", async (fail) => {
    const gate = held();
    const site = await openSite(SMALL_SITE, { wrap: gate.wrap });
    vi.spyOn(console, "error").mockImplementation(() => {});
    at(LAST_SECOND);
    gate.arm();
    const first = site.edit(ANA, typeInStory(1));
    await gate.reached;
    at(NEXT_MORNING);
    await site.edit(ANA, typeInStory(1));
    gate.release(fail);
    await first;
    await site.save();
    await site.settled();
    expect(days(site.memory)).toEqual([row(DAY_1, ANA, { edited: 1 }), row(DAY_2, ANA, { edited: 1 })]);
  });
});

describe("the app's writers", () => {
  let memory: MemoryD1;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const env = () => ({
    DB: asD1(memory), SESSION_SECRET: "test-secret", ENCRYPTION_KEY: "a".repeat(64),
    COLLABORATION: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json({ cleared: 0 }) }) },
  }) as unknown as Env;
  const run = (sql: string) => memory.raw.exec(sql);

  beforeEach(() => {
    memory = createMemoryD1();
    seedSite(memory, SMALL_SITE);
    db = drizzle(asD1(memory), { schema });
  });
  afterEach(() => memory.close());

  const publish = (verb: "published" | "synced", projectId = SITE_ID) =>
    recordActivity(db as never, { projectId, actorUserId: ANA, verb, entityType: "site" });

  it("adds each publish and each sync to the day", async () => {
    await publish("published");
    await publish("published");
    await publish("synced");
    expect(days(memory)).toEqual([row(DAY_1, ANA, { publishes: 2, syncs: 1 })]);
  });

  it("new activity rows have counted = 1", async () => {
    await publish("published");
    const site = await openSite();
    await site.edit(ANA, typeInStory(1));
    expect((await db.select().from(activity_log)).map((r) => r.counted)).toEqual([true]);
    expect(site.memory.raw.prepare("SELECT counted FROM activity_log").all().map((r) => r.counted)).toEqual([1]);
  });

  it("a late write for a deleted account or site adds no row", async () => {
    run(`UPDATE users SET deleted_at = '2026-12-29' WHERE id = ${ANA}`);
    await publish("published");
    expect(await db.select().from(activity_log)).toHaveLength(1);
    expect(days(memory)).toEqual([]);

    const site = await openSite();
    site.memory.raw.exec(`UPDATE users SET deleted_at = '2026-12-29' WHERE id = ${LUZ}`);
    await site.edit(LUZ, typeInStory(1));
    expect(days(site.memory)).toEqual([]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await deleteProjectCascade(drizzle(asD1(site.memory), { schema }), SITE_ID);
    // Only the counts reach a database whose activity table refuses the site.
    site.memory.raw.exec("PRAGMA foreign_keys = OFF");
    await site.edit(ANA, typeInStory(2));
    expect(site.memory.raw.prepare("SELECT COUNT(*) AS n FROM activity_log").get()).toEqual({ n: 1 });
    expect(days(site.memory)).toEqual([]);
  });

  it("records a new account once, and not a return to it", async () => {
    const signIn = async () => {
      const storage = createStateCookieStorage("test-secret");
      const session = await storage.getSession();
      session.set("oauth_state", "s");
      const cookie = (await storage.commitSession(session)).split(";")[0];
      return callbackLoader({
        request: new Request("http://localhost/auth/callback?code=c&state=s", { headers: { Cookie: cookie } }),
        context: { cloudflare: { env: env() } }, params: {},
      } as never);
    };
    expect(((await signIn()) as Response).status).toBe(302);
    await signIn();
    const id = (memory.raw.prepare("SELECT id FROM users WHERE github_id = 77").get() as { id: number }).id;
    expect(events(memory)).toEqual([{ day: DAY_1, kind: "person_joined", ref: `u${id}` }]);
  });

  it("deleting an account keeps the totals and removes u<id>", async () => {
    run(`UPDATE projects SET user_id = ${LUZ} WHERE id IN (${SITE_ID}, ${COURSE_ID})`);
    run(`INSERT INTO stat_events (day, kind, ref) VALUES ('2026-12-01', 'person_joined', 'u${ANA}'), ('2026-12-01', 'person_joined', 'u${LUZ}')`);
    await publish("published");
    at(NEXT_MORNING);
    await publish("synced");
    const response = await accountAction({
      request: new Request("http://localhost/account", {
        method: "POST", body: new URLSearchParams({ intent: "delete-account", confirmation: "ana" }),
      }),
      context: { get: (key: unknown) => (key === userContext ? { id: ANA } : undefined), cloudflare: { env: env() } },
      params: {},
    } as never) as Response;
    expect(response.status).toBe(302);

    const [first, second] = days(memory);
    expect([first.publishes, second.syncs]).toEqual([1, 1]);
    expect(first.person).toMatch(/^x/);
    expect(second.person).toBe(first.person);
    const written = events(memory);
    expect(written.map((e) => e.kind)).toEqual(["person_joined", "person_joined", "person_deleted"]);
    // Accounts are numbered in the order they joined, so a value found through
    // person_joined may lead to nothing in stat_days.
    expect(written[0].ref).toMatch(/^x/);
    expect(written[0].ref).not.toBe(first.person);
    expect(written[2].ref).not.toBe(written[0].ref);
    expect(written[1].ref).toBe(`u${LUZ}`);
    expect(written[2].ref).toMatch(/^x/);
    // A deleted account keeps the time it was deleted, so the event may not share its value.
    expect(written[2].ref).not.toBe(first.person);
  });

  it.each([
    ["deleting", deleteProjectCascade],
    ["unlinking", unlinkProjectCascade],
  ])("%s a site keeps the totals and removes s<id>", async (_name, remove) => {
    run(`INSERT INTO stat_events (day, kind, ref) VALUES ('2026-12-01', 'site_created', 's${SITE_ID}')`);
    await publish("published");
    await publish("published", COURSE_ID);
    await remove(db, SITE_ID);
    const rows = days(memory);
    expect(rows.map((r) => r.publishes)).toEqual([1, 1]);
    expect(rows.map((r) => r.site).sort()).toEqual([`s${COURSE_ID}`, expect.stringMatching(/^x/)]);
    const written = events(memory);
    expect(written.map((e) => e.kind)).toEqual(["site_created", "site_deleted"]);
    for (const e of written) expect(e.ref).toMatch(/^x/);
    expect(rows.map((d) => d.site)).not.toContain(written[0].ref);
    // Deleting it again finds nothing to record.
    await remove(db, SITE_ID);
    expect(events(memory)).toHaveLength(2);
  });

  it("records a course's deletion as a course, and the site it still held as leaving", async () => {
    await deleteProjectCascade(db, COURSE_ID);
    expect(events(memory).map((e) => [e.kind, e.ref])).toEqual([
      ["site_left_course", `s${SITE_ID}`],
      ["course_deleted", expect.stringMatching(/^x/)],
    ]);
  });

  it("records a site leaving and joining a course once each", async () => {
    const leave = () => detachChildFromCourse(db as never, env() as never, { courseProjectId: COURSE_ID, childProjectId: SITE_ID });
    expect((await leave()).detached).toBe(true);
    expect((await leave()).detached).toBe(false);
    run(`INSERT INTO project_invites (project_id, token, created_by, conferred_role, expires_at)
         VALUES (${COURSE_ID}, 'JOINCODE', ${LUZ}, 'member_site', '2099-01-01T00:00:00.000Z')`);
    const join = () => redeemForSite(db as never, { token: "JOINCODE", childProjectId: SITE_ID, userId: ANA });
    // Two people pressing Join at once both find the site free.
    const both = await Promise.all([join(), join()]);
    expect(both.map((r) => r.state)).toEqual(["ok", "ok"]);
    expect(await join()).toMatchObject({ state: "ok", alreadyAttached: true });
    expect(events(memory)).toEqual([
      { day: DAY_1, kind: "site_left_course", ref: `s${SITE_ID}` },
      { day: DAY_1, kind: "site_enrolled", ref: `s${SITE_ID}` },
    ]);
  });

  const importSite = (kind?: "course", waitUntil?: (promise: Promise<unknown>) => void) => importRepo({
    token: "t", installationId: 1, repoFullName: "owner/repo", userId: ANA, env: env(), ...(kind ? { kind } : {}), ...(waitUntil ? { waitUntil } : {}),
  } as never);

  it("a finished import adds site_created, and course_created for a course", async () => {
    const site = await importSite();
    expect(site.valid).toBe(true);
    await db.update(projects).set({ github_repo_full_name: "owner/other" }).where(eq(projects.id, site.projectId!));
    const course = await importSite("course");
    expect(events(memory).map((e) => [e.kind, e.ref])).toEqual([
      ["site_created", `s${site.projectId}`],
      ["course_created", `s${course.projectId}`],
    ]);
  });

  it("hands the entry for a finished import to the request's waitUntil, which settles with it written", async () => {
    const held: Promise<unknown>[] = [];
    const site = await importSite(undefined, (promise) => void held.push(promise));
    expect(site.valid).toBe(true);
    expect(held).toHaveLength(1);
    await Promise.all(held);
    expect(events(memory).map((e) => [e.kind, e.ref])).toEqual([["site_created", `s${site.projectId}`]]);
  });

  it("hands nothing over for a failed import", async () => {
    const held: Promise<unknown>[] = [];
    run("CREATE TRIGGER refuse_landing BEFORE INSERT ON project_landing BEGIN SELECT RAISE(ABORT, 'refused'); END");
    await expect(importSite(undefined, (promise) => void held.push(promise))).rejects.toThrow();
    expect(held).toHaveLength(0);
  });

  it("a refused write to the events, handed to waitUntil, is logged and does not reject", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const held: Promise<unknown>[] = [];
    run("DROP TABLE stat_events");
    expect((await importSite(undefined, (promise) => void held.push(promise))).valid).toBe(true);
    await expect(Promise.all(held)).resolves.toBeDefined();
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("a failed import adds no site_created and no site_deleted", async () => {
    run("CREATE TRIGGER refuse_landing BEFORE INSERT ON project_landing BEGIN SELECT RAISE(ABORT, 'refused'); END");
    await expect(importSite()).rejects.toThrow();
    expect(memory.raw.prepare("SELECT COUNT(*) AS n FROM projects WHERE github_repo_full_name = 'owner/repo'").get()).toEqual({ n: 0 });
    expect(events(memory)).toEqual([]);
  });

  it("a refused write to the events does not undo an import, nor stop one being rolled back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    run("DROP TABLE stat_events");
    expect((await importSite()).valid).toBe(true);
    expect(memory.raw.prepare("SELECT COUNT(*) AS n FROM projects WHERE github_repo_full_name = 'owner/repo'").get()).toEqual({ n: 1 });
    run("UPDATE projects SET github_repo_full_name = 'owner/kept' WHERE github_repo_full_name = 'owner/repo'");
    run("CREATE TRIGGER refuse_landing BEFORE INSERT ON project_landing BEGIN SELECT RAISE(ABORT, 'refused'); END");
    await expect(importSite()).rejects.toThrow(/refused|project_landing/);
    expect(memory.raw.prepare("SELECT COUNT(*) AS n FROM projects WHERE github_repo_full_name = 'owner/repo'").get()).toEqual({ n: 0 });
  });
});
