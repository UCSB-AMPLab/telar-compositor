/**
 * The reports of the real collaboration object, on real sockets and D1: who is
 * editing, what the database refused, and that a counter that throws or never
 * answers holds up nothing.
 *
 * @version v1.6.0-beta
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";

import { signInternalMarker } from "../../workers/auth";
import { tableColumnDetail } from "~/lib/story-columns";
import type { LoadReport } from "../../workers/load-state";
import type { ProjectCollaborationDO } from "../../workers/collaboration";
import { hibernate } from "./helpers/hibernate";
import {
  MESSAGE_SYNC, addMember, attemptUpgrade, drainAcceptanceFrames, openSocket, seedProject, stubFor, type Fixture,
} from "./helpers/collaboration-client";

type Inside = { env: Env };
const touched = new Set<DurableObjectStub>();

afterEach(async () => {
  for (const stub of touched) {
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAlarm();
      for (const ws of state.getWebSockets()) {
        try { ws.close(1000, "test over"); } catch { /* already closed */ }
      }
    });
  }
  touched.clear();
  vi.restoreAllMocks();
});

/** Puts a counter of the test's own in the object, and returns what it is told. */
async function listen(fixture: Fixture, answer: () => Promise<void> = async () => {}): Promise<LoadReport[]> {
  const stub = stubFor(fixture.projectId);
  touched.add(stub);
  const told: LoadReport[] = [];
  await runInDurableObject(stub, (instance) => {
    const object = instance as unknown as Inside;
    const LOAD = { idFromName: () => "id", get: () => ({ report: (r: LoadReport) => { told.push(r); return answer(); } }) };
    object.env = { ...object.env, LOAD: LOAD as unknown as Env["LOAD"] };
  });
  return told;
}

/** Makes the database refuse the statements `refuse` names, as an overloaded one does. */
async function overload(fixture: Fixture, refuse: (sql: string) => boolean): Promise<void> {
  await runInDurableObject(stubFor(fixture.projectId), (instance) => {
    const object = instance as unknown as Inside;
    const real = env.DB;
    const sqls = new WeakMap<object, string>();
    const fail = () => Promise.reject(new Error("D1_ERROR: D1 DB is overloaded. Requests queued for too long."));
    const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
      const wrapped = new Proxy(statement, { get: (target, key) => {
        if (key === "bind") return (...args: unknown[]) => wrap(target.bind(...args), sql);
        if (refuse(sql) && ["run", "first", "all", "raw"].includes(String(key))) return fail;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      sqls.set(wrapped, sql);
      inner.set(wrapped, statement);
      return wrapped;
    };
    const inner = new WeakMap<object, D1PreparedStatement>();
    object.env = { ...object.env, DB: {
      prepare: (sql: string) => wrap(real.prepare(sql), sql),
      batch: (statements: D1PreparedStatement[]) =>
        statements.some((s) => refuse(sqls.get(s) ?? "")) ? fail() : real.batch(statements.map((s) => inner.get(s)!)),
    } as unknown as D1Database };
  });
}

async function editor(fixture: Fixture) {
  const socket = await openSocket(fixture, "new");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, await drainAcceptanceFrames(socket));
  return {
    socket,
    type(text: string) {
      const before = Y.encodeStateVector(doc);
      (doc.getArray<Y.Map<unknown>>("stories").get(0).get("title") as Y.Text).insert(0, text);
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc, before));
      socket.ws.send(encoding.toUint8Array(encoder));
    },
  };
}

async function save(fixture: Fixture): Promise<number> {
  const { sigHex, timestamp } = await signInternalMarker(fixture.projectId, "test-session-secret", "snapshot");
  const response = await stubFor(fixture.projectId).fetch(new Request("https://internal/snapshot", {
    method: "POST",
    headers: {
      "X-Internal-Auth": sigHex, "X-Internal-Timestamp": String(timestamp), "X-Internal-Project": String(fixture.projectId),
    },
  }));
  await response.text();
  return response.status;
}

/** Runs the object's alarm in place, and answers whether it threw. */
const alarm = (fixture: Fixture) =>
  runInDurableObject(stubFor(fixture.projectId), async (instance) => {
    try { await (instance as ProjectCollaborationDO).alarm(); return false; } catch { return true; }
  });

const title = async (fixture: Fixture) =>
  (await env.DB.prepare("SELECT title FROM stories WHERE project_id = ?").bind(fixture.projectId).first<{ title: string }>())!.title;
const refusals = (told: LoadReport[]) => told.filter((r) => r.kind === "refused").length;
const site = (fixture: Fixture, people: number) => ({ kind: "site", siteId: fixture.projectId, people });

describe("the collaboration object's reports", () => {
  it("one person with two tabs counts once, and the last to leave is told at once", async () => {
    const fixture = await seedProject("load-people");
    const told = await listen(fixture);
    const first = await editor(fixture);
    const second = await editor(fixture);
    expect(told).toEqual([site(fixture, 1)]);
    first.socket.ws.close(1000);
    second.socket.ws.close(1000);
    await vi.waitFor(() => expect(told).toEqual([site(fixture, 1), site(fixture, 0)]), { timeout: 5000 });
  }, 20_000);

  it("reports the people who joined within the minute at an alarm the object already has", async () => {
    const fixture = await seedProject("load-late");
    const told = await listen(fixture);
    await editor(fixture);
    await editor(await addMember(fixture, "load-late-second"));
    expect(told).toHaveLength(1);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 61_000);
    await alarm(fixture);
    expect(told[1]).toMatchObject(site(fixture, 2));
  }, 20_000);

  it("ten edits in a minute send one report", async () => {
    const fixture = await seedProject("load-edits");
    const told = await listen(fixture);
    const { type } = await editor(fixture);
    for (let i = 0; i < 10; i++) type("a");
    await vi.waitFor(async () => {
      expect(await save(fixture)).toBe(200);
      expect(await title(fixture)).toBe(`${"a".repeat(10)}${fixture.storyTitle}`);
    }, { timeout: 5000 });
    expect(told).toEqual([site(fixture, 1)]);
  }, 20_000);

  it("an object that left memory since its last report keeps to the minute", async () => {
    const fixture = await seedProject("load-evicted");
    await listen(fixture);
    const { type } = await editor(fixture);
    await hibernate(stubFor(fixture.projectId));
    const told = await listen(fixture);
    type("a");
    await vi.waitFor(async () => {
      expect(await save(fixture)).toBe(200);
      expect(await title(fixture)).toBe(`a${fixture.storyTitle}`);
    }, { timeout: 5000 });
    expect(told).toEqual([]);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 61_000);
    type("b");
    await vi.waitFor(() => expect(told).toHaveLength(1), { timeout: 5000 });
  }, 20_000);

  it("an edit reports the site once a minute has passed, and a message that changes nothing does not", async () => {
    const fixture = await seedProject("load-edit-later");
    const told = await listen(fixture);
    const { socket, type } = await editor(fixture);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 50_000);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, new Y.Doc());
    vi.spyOn(Date, "now").mockImplementation(() => now + 61_000);
    socket.ws.send(encoding.toUint8Array(encoder));
    await socket.next();
    expect(told).toHaveLength(1);
    type("a");
    await vi.waitFor(() => expect(told).toHaveLength(2), { timeout: 5000 });
  }, 20_000);

  for (const [name, answer] of [
    ["throws", async () => { throw new Error("counter down"); }],
    ["never answers", () => new Promise<void>(() => {})],
  ] as const) {
    it(`a counter that ${name} changes nothing in join, edit, or save`, async () => {
      const fixture = await seedProject("load-broken");
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const told = await listen(fixture, answer);
      const { socket, type } = await editor(fixture);
      type("a");
      expect(await save(fixture)).toBe(200);
      expect(await title(fixture)).toBe(`a${fixture.storyTitle}`);
      await overload(fixture, (sql) => /yjs_state/.test(sql));
      type("b");
      expect(await save(fixture)).toBe(500);
      socket.ws.close(1000);
      await vi.waitFor(() => expect(told).toContainEqual(expect.objectContaining(site(fixture, 0))), { timeout: 5000 });
      expect(told).toContainEqual({ kind: "refused" });
    }, 20_000);
  }

  it("a forced save the database refuses counts once", async () => {
    const fixture = await seedProject("load-forced");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = await listen(fixture);
    const { type } = await editor(fixture);
    type("a");
    await overload(fixture, (sql) => /^UPDATE projects SET yjs_state/.test(sql) || /UPDATE projects/.test(sql));
    expect(await save(fixture)).toBe(500);
    expect(refusals(told)).toBe(1);
  }, 20_000);

  it("a retried save that then lands is not a refusal; one refused again is", async () => {
    const fixture = await seedProject("load-retried");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = await listen(fixture);
    const { type } = await editor(fixture);
    type("a");
    await vi.waitFor(async () => expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM stat_days WHERE site_ref = ?")
      .bind(`s${fixture.projectId}`).first<{ n: number }>())!.n).toBe(1), { timeout: 5000 });
    await overload(fixture, (sql) => /UPDATE projects/.test(sql));
    expect(await alarm(fixture)).toBe(true);
    await overload(fixture, () => false);
    expect(await alarm(fixture)).toBe(false);
    expect(await title(fixture)).toBe(`a${fixture.storyTitle}`);
    expect(refusals(told)).toBe(0);

    type("b");
    await vi.waitFor(() => runInDurableObject(stubFor(fixture.projectId), (instance) => {
      const doc = (instance as unknown as { ydoc: Y.Doc }).ydoc;
      expect(String(doc.getArray<Y.Map<unknown>>("stories").get(0).get("title"))).toMatch(/^ba/);
    }), { timeout: 5000 });
    await overload(fixture, (sql) => /UPDATE projects/.test(sql));
    expect(await alarm(fixture)).toBe(true);
    expect(await alarm(fixture)).toBe(true);
    expect(refusals(told)).toBe(1);
  }, 20_000);

  it("a person who cannot join because the database refuses the check counts once", async () => {
    const fixture = await seedProject("load-join");
    const told = await listen(fixture);
    await overload(fixture, (sql) => /project_members/.test(sql));
    await expect(attemptUpgrade(fixture, "new")).rejects.toThrow(/overloaded/);
    expect(told).toEqual([{ kind: "refused" }]);
  }, 20_000);

  it("a person who cannot join because the document cannot be loaded counts once", async () => {
    const fixture = await seedProject("load-open");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = await listen(fixture);
    await overload(fixture, (sql) => /yjs_state/.test(sql));
    expect((await attemptUpgrade(fixture, "new")).status).toBe(503);
    expect(told).toEqual([{ kind: "refused" }]);
  }, 20_000);

  it("counts the permanent counts refused after a save only when their retry is refused too", async () => {
    const fixture = await seedProject("load-counts");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failures = () => logged.mock.calls.filter(([line]) => /^\[(activity|statistics)\]/.test(String(line))).length;
    const told = await listen(fixture);
    const { type } = await editor(fixture);
    await overload(fixture, (sql) => /stat_days/.test(sql));
    type("a");
    await vi.waitFor(() => expect(failures()).toBe(1), { timeout: 5000 });
    expect(refusals(told)).toBe(0);
    expect(await save(fixture)).toBe(200);
    await vi.waitFor(() => expect(refusals(told)).toBe(1), { timeout: 5000 });
    expect(await save(fixture)).toBe(200);
    await vi.waitFor(() => expect(failures()).toBe(3), { timeout: 5000 });
    expect(refusals(told)).toBe(1);
  }, 20_000);

  /** Refuses the first `times` statements that match. */
  const firstOnly = (pattern: RegExp, times: number) => {
    let left = times;
    return (sql: string) => pattern.test(sql) && left-- > 0;
  };

  async function route(fixture: Fixture, op: string, body: unknown, query = "", detail?: string): Promise<number> {
    const { sigHex, timestamp } = await signInternalMarker(fixture.projectId, "test-session-secret", op, undefined, detail);
    const response = await stubFor(fixture.projectId).fetch(new Request(`https://internal/${op}${query}`, {
      method: "POST",
      headers: {
        "X-Internal-Auth": sigHex, "X-Internal-Timestamp": String(timestamp), "X-Internal-Project": String(fixture.projectId),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }));
    await response.text();
    return response.status;
  }

  for (const [what, pattern] of [["save", /UPDATE projects/], ["load", /yjs_state/]] as const) {
    it(`clearing course markers: a ${what} refused once and then taken is not a refusal`, async () => {
      const fixture = await seedProject("load-markers-once");
      vi.spyOn(console, "error").mockImplementation(() => {});
      const told = await listen(fixture);
      // With the document open, the first refusal meets the save.
      if (what === "save") await editor(fixture);
      await overload(fixture, firstOnly(pattern, 1));
      expect(await route(fixture, "clear-course-markers", { courseProjectId: 5 })).toBe(200);
      expect(refusals(told)).toBe(0);
    }, 20_000);

    it(`clearing course markers: a ${what} refused at every attempt counts once`, async () => {
      const fixture = await seedProject("load-markers-all");
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const told = await listen(fixture);
      // With the document open, the first refusal meets the save.
      if (what === "save") await editor(fixture);
      await overload(fixture, (sql) => pattern.test(sql));
      expect(await route(fixture, "clear-course-markers", { courseProjectId: 5 })).toBe(503);
      expect(logged.mock.calls.filter(([line]) => /flush attempt/.test(String(line)))).toHaveLength(3);
      expect(refusals(told)).toBe(1);
    }, 20_000);
  }

  it("a glossary column the database refuses to remove counts once", async () => {
    const fixture = await seedProject("load-glossary");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = await listen(fixture);
    await overload(fixture, (sql) => /extra_columns FROM glossary_terms/.test(sql) && /^SELECT id, extra_columns/.test(sql));
    expect(await route(fixture, "remove-table-column", {}, "?table=glossary&column=notes", tableColumnDetail("glossary", "notes"))).toBe(503);
    expect(refusals(told)).toBe(1);
  }, 20_000);

  it("a restore the database refuses counts once, before its save and in it", async () => {
    const fixture = await seedProject("load-restore");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = await listen(fixture);
    await editor(fixture);
    const body = { stories: [{ storyId: "lost", steps: [], layers: [] }] };
    await overload(fixture, (sql) => /^SELECT/.test(sql));
    expect(await route(fixture, "restore-orphans", body)).toBe(503);
    expect(refusals(told)).toBe(1);
    await overload(fixture, (sql) => /UPDATE projects/.test(sql));
    expect(await route(fixture, "restore-orphans", body)).toBe(503);
    expect(refusals(told)).toBe(2);
  }, 20_000);

  it("an import whose objects the database refuses to read back counts once", async () => {
    const fixture = await seedProject("load-settle");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = await listen(fixture);
    await editor(fixture);
    await overload(fixture, (sql) => /^SELECT id, object_id FROM objects WHERE project_id = \?$/.test(sql));
    expect(await route(fixture, "ingest-sync", {
      opId: 8, objects: { insert: [{ object_id: "map", title: "Map" }] },
    })).toBe(503);
    expect(refusals(told)).toBe(1);
  }, 20_000);

  it("an import's rename the database refuses counts once", async () => {
    const fixture = await seedProject("load-ingest");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = await listen(fixture);
    await editor(fixture);
    await overload(fixture, (sql) => /SELECT id, object_id FROM objects/.test(sql));
    expect(await route(fixture, "ingest-sync", { opId: 9, objects: { rename: [{ from: "a", to: "b", docId: 1, stepValues: [], rules: {} }] } })).toBe(503);
    expect(refusals(told)).toBe(1);
  }, 20_000);

  it("a count the counter did not take goes out again at the next alarm, and not with an edit", async () => {
    const fixture = await seedProject("load-untaken");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let down = true;
    const told = await listen(fixture, async () => { if (down) throw new Error("counter down"); });
    const { type } = await editor(fixture);
    expect(told).toHaveLength(1);
    type("a");
    expect(await save(fixture)).toBe(200);
    expect(told).toHaveLength(1);
    down = false;
    await alarm(fixture);
    expect(told).toHaveLength(2);
    expect(told[1]).toMatchObject(site(fixture, 1));
    await alarm(fixture);
    expect(told).toHaveLength(2);
  }, 20_000);
});
