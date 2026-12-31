/**
 * The storage of a deleted site's object, against the real object, real
 * sockets and the real database.
 *
 * The storage is emptied only after a signed notice, and only when the database
 * answers that the site's row is absent. Every other answer leaves it as it is.
 * A notice that could not be completed is recorded, and an alarm completes it;
 * an alarm with no recorded notice deletes nothing. Once the storage is empty,
 * nothing that arrives late writes to it, in the same instance or the next.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import * as Y from "yjs";

import { signInternalMarker } from "../../workers/auth";
import { hibernate } from "./helpers/hibernate";
import {
  clientSyncStep1,
  drainAcceptanceFrames,
  openSocket,
  seedProject,
  stubFor,
  type Fixture,
  type Socket,
} from "./helpers/collaboration-client";
import { clientEdit, installProbe, signedFor, waitUntil, type Internals, type ProbeCall } from "./helpers/instrumentation";

const EVICTION_TIMEOUT = 60_000;
const touched = new Set<DurableObjectStub>();

afterEach(async () => {
  vi.restoreAllMocks();
  for (const stub of touched) {
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAlarm();
      for (const ws of state.getWebSockets()) {
        try { ws.close(1000, "test over"); } catch { /* already closed */ }
      }
    });
  }
  touched.clear();
});

interface Site { fixture: Fixture; stub: DurableObjectStub; socket: Socket; state: Uint8Array }

/** A site with an editor connected and one edit in the object's log. */
async function editedSite(label: string): Promise<Site> {
  const fixture = await seedProject(label);
  const stub = stubFor(fixture.projectId);
  touched.add(stub);
  await env.DB.prepare("INSERT INTO project_config (project_id, title, story_key) VALUES (?, 'Site', 'k')")
    .bind(fixture.projectId).run();
  const socket = await openSocket(fixture, "0");
  const state = clientEdit(socket, await drainAcceptanceFrames(socket), appendTitle(" one"));
  await waitUntil(stub, (doc) => titleOf(doc) === "Site one");
  await vi.waitFor(async () => {
    const held = await stored(stub);
    expect(held.alarm).not.toBeNull();
    expect(held.keys).toContain("projectId");
    expect(held.keys.some((key) => key.startsWith("log:"))).toBe(true);
  });
  return { fixture, stub, socket, state };
}

const titleOf = (doc: Y.Doc) => String(doc.getMap("config").get("title"));
const appendTitle = (text: string) => (doc: Y.Doc) => {
  const title = doc.getMap("config").get("title") as Y.Text;
  title.insert(title.length, text);
};

/** Delete the site's rows, as the application's cascade does before its notice. */
async function deleteRows({ projectId }: Fixture): Promise<void> {
  const tables = [
    "entity_contributors", "member_editing_time", "stories", "project_config", "project_landing",
    "project_members", "activity_log",
  ];
  await env.DB.batch([
    ...tables.map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE project_id = ?`).bind(projectId)),
    env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(projectId),
  ]);
}

/** What the object's storage holds, read past the object itself. */
function stored(stub: DurableObjectStub): Promise<{ keys: string[]; alarm: number | null }> {
  return runInDurableObject(stub, async (_instance, state) => ({
    keys: [...(await state.storage.list()).keys()],
    alarm: await state.storage.getAlarm(),
  }));
}

const EMPTY = { keys: [], alarm: null };
/** The key that records a notice still to be completed. */
const NOTICE_KEY = "deletionNotice";

const clearAlarm = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());

/** Count the alarms of this instance that reach their phases. */
async function countPhases(stub: DurableObjectStub): Promise<{ run: number }> {
  const phases = { run: 0 };
  await runInDurableObject(stub, (instance) => {
    const internals = instance as unknown as { runAlarmPhases: (...args: unknown[]) => Promise<void> };
    const inner = internals.runAlarmPhases.bind(instance);
    internals.runAlarmPhases = (...args) => { phases.run += 1; return inner(...args); };
  });
  return phases;
}

async function notice(fixture: Fixture, userId?: number): Promise<number> {
  const path = userId === undefined ? "/notify-deleted" : `/notify-deleted?userId=${userId}`;
  const res = await stubFor(fixture.projectId).fetch(
    await signedFor(fixture, path, "notify-deleted", userId === undefined ? {} : { binding: String(userId) }),
  );
  await res.text();
  return res.status;
}

/** Make this instance's read of the site's row answer what `first` answers. */
function answerRowRead(stub: DurableObjectStub, first: () => Promise<unknown>): Promise<void> {
  return runInDurableObject(stub, (instance) => {
    const internals = instance as unknown as Internals;
    const inner = internals.env.DB;
    const DB = {
      prepare: (sql: string) => (/COUNT\(\*\).*FROM projects/.test(sql) ? { bind: () => ({ first }) } : inner.prepare(sql)),
      batch: (statements: D1PreparedStatement[]) => inner.batch(statements),
    };
    internals.env = { ...internals.env, DB: DB as unknown as D1Database };
  });
}

/** Call a handler the runtime calls, on whatever instance is current. */
function deliver(
  { stub, fixture }: Site,
  event: (instance: Internals & Handlers, ws: WebSocket) => Promise<void>,
): Promise<void> {
  return runInDurableObject(stub, async (instance) => {
    const [, server] = Object.values(new WebSocketPair());
    server.accept();
    server.serializeAttachment({
      userId: fixture.userId, projectId: fixture.projectId, role: "convenor", generation: 0,
      membershipCheckedAt: Date.now(),
    });
    await event(instance as unknown as Internals & Handlers, server);
  });
}
interface Handlers {
  webSocketClose(ws: WebSocket, code: number): Promise<void>;
  webSocketMessage(ws: WebSocket, message: ArrayBuffer): Promise<void>;
}

/** A signed request that begins a freeze, as a publish sends it. */
async function beginFreeze({ projectId, userId }: Fixture): Promise<Request> {
  const control = `begin:publish:${crypto.randomUUID()}`;
  const { sigHex, timestamp } = await signInternalMarker(projectId, env.SESSION_SECRET, "freeze", userId, control);
  return new Request(`https://internal/freeze?${new URLSearchParams({ control, userId: String(userId) })}`, {
    method: "POST",
    headers: {
      "X-Internal-Auth": sigHex,
      "X-Internal-Timestamp": String(timestamp),
      "X-Internal-Project": String(projectId),
    },
  });
}

const lateMessage = () => clientSyncStep1(new Y.Doc()).slice().buffer as ArrayBuffer;
const LATE_EVENTS: Array<[string, (instance: Internals & Handlers, ws: WebSocket) => Promise<void>]> = [
  ["close", (instance, ws) => instance.webSocketClose(ws, 1000)],
  ["message", (instance, ws) => instance.webSocketMessage(ws, lateMessage())],
  ["alarm", (instance) => instance.alarm()],
];

describe("a notice that the site was deleted", () => {
  it("empties the storage, the alarm included, when the row is absent", async () => {
    const site = await editedSite("gone");
    await deleteRows(site.fixture);

    expect(await notice(site.fixture)).toBe(200);

    expect(await stored(site.stub)).toEqual(EMPTY);
    await vi.waitFor(() => expect(site.socket.closes[0]).toEqual({ code: 1000, reason: "project_deleted" }));
  });

  it("leaves every key in place, and no record, when the row is present", async () => {
    const site = await editedSite("present");
    const before = await stored(site.stub);
    await clearAlarm(site.stub);

    expect(await notice(site.fixture)).toBe(200);

    const after = await stored(site.stub);
    expect(after.keys).toEqual(expect.arrayContaining(before.keys));
    expect(after.keys).not.toContain(NOTICE_KEY);
    // The alarm the record had must not put off the next periodic save.
    expect(after.alarm! - Date.now()).toBeLessThanOrEqual(30_000);
    const again = await openSocket(site.fixture, "0");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await drainAcceptanceFrames(again));
    expect(titleOf(doc)).toBe("Site one");
  });

  it.each([
    ["the read throws", async () => { throw new Error("D1 unavailable"); }],
    ["the read answers nothing", async () => null],
  ])("leaves every key in place and answers a failure when %s", async (_label, first) => {
    const site = await editedSite("unknown");
    const before = await stored(site.stub);
    await answerRowRead(site.stub, first);

    expect(await notice(site.fixture)).toBe(503);

    expect((await stored(site.stub)).keys).toEqual(expect.arrayContaining(before.keys));
  });

  it("leaves every key in place when it names one person, even with the row absent", async () => {
    const site = await editedSite("person");
    const before = await stored(site.stub);
    await deleteRows(site.fixture);

    expect(await notice(site.fixture, site.fixture.userId)).toBe(200);

    expect((await stored(site.stub)).keys).toEqual(expect.arrayContaining(before.keys));
  });

  it.each([["the same", false], ["a new", true]])("leaves the storage in place when the object belongs to another site, in %s instance", async (_label, evict) => {
    const site = await editedSite("mismatch");
    const gone = await seedProject("mismatch-gone");
    await deleteRows(gone);
    if (evict) {
      await closesHandled(site);
      await hibernate(site.stub);
    }
    // Read here, because the save after the last close clears the log.
    const before = await stored(site.stub);
    const res = await site.stub.fetch(await signedFor(gone, "/notify-deleted", "notify-deleted"));
    await res.text();

    expect(res.status).toBe(409);
    const { keys } = await stored(site.stub);
    expect(keys).toEqual(expect.arrayContaining(before.keys));
    expect(keys).not.toContain(NOTICE_KEY);
  }, EVICTION_TIMEOUT);

  it.each([["once", false], ["then, and again in the next alarm", true]])(
    "keeps the storage when the object belongs to another site and its owner is unread %s",
    async (_label, unreadInAlarm) => {
      const site = await editedSite("owner-unread");
      const gone = await seedProject("owner-unread-gone");
      await deleteRows(gone);
      await closesHandled(site);
      await hibernate(site.stub);
      const before = await stored(site.stub);
      const owner = { unread: true };
      await installProbe(site.stub, {
        calls: [],
        intercept: (operation, _phase, args, invoke) =>
          (operation === "get" && args[0] === "projectId" && owner.unread
            ? Promise.reject(new Error("storage unavailable")) : invoke()),
      });

      const res = await site.stub.fetch(await signedFor(gone, "/notify-deleted", "notify-deleted"));
      await res.text();

      expect(res.status).toBe(503);
      const waiting = await stored(site.stub);
      expect(waiting.keys).toEqual(expect.arrayContaining([...before.keys, NOTICE_KEY]));
      expect(waiting.alarm).not.toBeNull();
      if (unreadInAlarm) {
        // Its phases may fail on the same read.
        await runInDurableObject(site.stub, (instance) => (instance as unknown as Internals).alarm().catch(() => {}));
        expect((await stored(site.stub)).keys).toEqual(expect.arrayContaining([...before.keys, NOTICE_KEY]));
      }
      owner.unread = false;
      await runAlarm(site.stub);
      const { keys } = await stored(site.stub);
      expect(keys).toEqual(expect.arrayContaining(before.keys));
      expect(keys).not.toContain(NOTICE_KEY);
    },
    EVICTION_TIMEOUT,
  );

  it("leaves nothing behind of an edit sent just before it", async () => {
    const site = await editedSite("in-flight");
    await deleteRows(site.fixture);
    clientEdit(site.socket, site.state, appendTitle(" two"));

    expect(await notice(site.fixture)).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(await stored(site.stub)).toEqual(EMPTY);
  }, EVICTION_TIMEOUT);

  it("refuses a write that work begun before it issues after it", async () => {
    const site = await editedSite("straggler");
    await deleteRows(site.fixture);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let asked = 0;
    await installProbe(site.stub, {
      calls: [],
      // The first alone: the notice reads the alarm too.
      intercept: (operation, _phase, _args, invoke) =>
        (operation === "getAlarm" && (asked += 1) === 1 ? held.then(() => null) : invoke()),
    });
    let arming!: Promise<void>;
    await runInDurableObject(site.stub, (instance) => {
      arming = (instance as unknown as Internals).scheduleSnapshot();
    });

    expect(await notice(site.fixture)).toBe(200);
    await runInDurableObject(site.stub, async (instance) => {
      release();
      await arming;
      await (instance as unknown as { bindIdentity: () => Promise<boolean> }).bindIdentity();
    });

    expect(await stored(site.stub)).toEqual(EMPTY);
  });

  it("answers a failure when the deletion fails, and a second notice completes it", async () => {
    const site = await editedSite("retry");
    await deleteRows(site.fixture);
    const failing = { on: true };
    await failDeleteAll(site.stub, failing);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await notice(site.fixture)).toBe(503);
    expect(said.mock.calls.some(([line]) => String(line).includes("[site-deletion]"))).toBe(true);
    expect((await stored(site.stub)).keys).toContain("projectId");

    failing.on = false;
    expect(await notice(site.fixture)).toBe(200);
    expect(await stored(site.stub)).toEqual(EMPTY);
  });
});

describe("what arrives while the site's row is being counted", () => {
  it("waits until the storage is empty", async () => {
    const site = await editedSite("counting");
    await deleteRows(site.fixture);
    const count = { asked: false, answered: false };
    await answerRowRead(site.stub, async () => {
      count.asked = true;
      while (!count.answered) await new Promise((resolve) => setTimeout(resolve, 5));
      return { found: 0 };
    });

    const answer = notice(site.fixture);
    await vi.waitFor(() => expect(count.asked).toBe(true));
    let closedOnArrival: boolean | null = null;
    const later = runInDurableObject(site.stub, (instance) => {
      closedOnArrival = (instance as unknown as { storageDeletion: { closed: boolean } }).storageDeletion.closed;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    count.answered = true;

    expect(await answer).toBe(200);
    await later;
    expect(closedOnArrival).toBe(true);
  });

  it("is told of the deletion and closed when it is a socket accepted by work already begun", async () => {
    const site = await editedSite("counting-socket");
    await deleteRows(site.fixture);
    const accepted: { code: number | null } = { code: null };
    let ctx!: DurableObjectState;
    await runInDurableObject(site.stub, (_instance, state) => { ctx = state; });
    await answerRowRead(site.stub, async () => {
      const [client, server] = Object.values(new WebSocketPair());
      ctx.acceptWebSocket(server);
      client.accept();
      client.addEventListener("close", (event) => { accepted.code = event.code; });
      return { found: 0 };
    });

    expect(await notice(site.fixture)).toBe(200);

    await vi.waitFor(() => expect(accepted.code).toBe(1000));
  });
});

describe("what arrives after the storage was emptied", () => {
  it.each(LATE_EVENTS)("a late %s writes nothing in the same instance", async (_label, event) => {
    const site = await editedSite("late-same");
    await deleteRows(site.fixture);
    await notice(site.fixture);

    await deliver(site, event);

    expect(await stored(site.stub)).toEqual(EMPTY);
  });

  it.each(LATE_EVENTS)("a late %s writes nothing in a new instance", async (_label, event) => {
    const site = await editedSite("late-new");
    await deleteRows(site.fixture);
    await notice(site.fixture);
    await closesHandled(site);
    await hibernate(site.stub);

    await deliver(site, event);

    expect(await stored(site.stub)).toEqual(EMPTY);
  }, EVICTION_TIMEOUT);

  it.each(LATE_EVENTS)("a late %s writes nothing in a new instance with a socket still attached", async (_label, event) => {
    const site = await editedSite("late-attached");
    await deleteRows(site.fixture);
    await notice(site.fixture);
    await runInDurableObject(site.stub, (_instance, state) => {
      const [, server] = Object.values(new WebSocketPair());
      state.acceptWebSocket(server);
      server.serializeAttachment({
        userId: site.fixture.userId, projectId: site.fixture.projectId, role: "convenor", generation: 0,
        membershipCheckedAt: Date.now(),
      });
    });
    await hibernate(site.stub);

    await deliver(site, event);

    expect(await stored(site.stub)).toEqual(EMPTY);
  }, EVICTION_TIMEOUT);

  it.each([["the same", false], ["a new", true]])("a late freeze writes nothing in %s instance", async (_label, evict) => {
    const site = await editedSite("late-freeze");
    await deleteRows(site.fixture);
    await notice(site.fixture);
    if (evict) await hibernate(site.stub);

    const res = await site.stub.fetch(await beginFreeze(site.fixture));
    await res.text();

    expect(res.status).toBe(503);
    expect(await stored(site.stub)).toEqual(EMPTY);
  }, EVICTION_TIMEOUT);
});

const runAlarm = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (instance) => (instance as unknown as Internals).alarm());

/** Let the notice's closes reach the object, and the save that follows the last. */
async function closesHandled({ stub, socket }: Site): Promise<void> {
  try { socket.ws.close(1000); } catch { /* already closed */ }
  await vi.waitFor(async () => {
    expect(await runInDurableObject(stub, (_i, state) => state.getWebSockets().length)).toBe(0);
  });
}

/** Refuse every `deleteAll` of this instance while `failing.on`. */
async function failDeleteAll(stub: DurableObjectStub, failing: { on: boolean }): Promise<void> {
  await installProbe(stub, {
    calls: [],
    intercept: (operation, _phase, _args, invoke) => {
      if (operation === "deleteAll" && failing.on) return Promise.reject(new Error("storage unavailable"));
      return invoke();
    },
  });
}

/** Refuse one operation of the storage this instance holds for the deletion. */
const refuseHeld = (stub: DurableObjectStub, operation: "put" | "delete" | "sync") =>
  runInDurableObject(stub, (instance) => {
    const deletion = (instance as unknown as { storageDeletion: { emptying: DurableObjectStorage } }).storageDeletion;
    const held = deletion.emptying;
    deletion.emptying = new Proxy(held, {
      get: (target, key) => {
        if (key === operation) return () => Promise.reject(new Error("storage unavailable"));
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });

describe("an alarm with no recorded notice", () => {
  it.each([["the same", false], ["a new", true]])(
    "keeps every key, and does not count the site's row, when the row is absent, in %s instance",
    async (_label, evict) => {
      const site = await editedSite("alarm-no-notice");
      await closesHandled(site);
      const before = await stored(site.stub);
      await deleteRows(site.fixture);
      if (evict) await hibernate(site.stub);
      let counts = 0;
      await answerRowRead(site.stub, async () => { counts += 1; return { found: 0 }; });

      await runAlarm(site.stub);

      expect(counts).toBe(0);
      expect((await stored(site.stub)).keys).toEqual(expect.arrayContaining(before.keys));
    },
    EVICTION_TIMEOUT,
  );
});

describe("an alarm after a notice that could not be completed", () => {
  it.each([["the same", false], ["a new", true]])(
    "empties the storage once the row is read as absent, in %s instance",
    async (_label, evict) => {
      const site = await editedSite("notice-unread");
      await deleteRows(site.fixture);
      const read = { fails: true };
      await answerRowRead(site.stub, async () => {
        if (read.fails) throw new Error("D1 unavailable");
        return { found: 0 };
      });
      expect(await notice(site.fixture)).toBe(503);
      await closesHandled(site);
      const waiting = await stored(site.stub);
      expect(waiting.keys).toEqual(expect.arrayContaining([NOTICE_KEY, "projectId"]));
      expect(waiting.alarm).not.toBeNull();
      if (evict) await hibernate(site.stub);
      read.fails = false;

      await runAlarm(site.stub);

      expect(await stored(site.stub)).toEqual(EMPTY);
    },
    EVICTION_TIMEOUT,
  );

  it.each([["the same", false], ["a new", true]])(
    "empties the storage after a failed deletion, in %s instance",
    async (_label, evict) => {
      const site = await editedSite("notice-failed");
      await deleteRows(site.fixture);
      const failing = { on: true };
      await failDeleteAll(site.stub, failing);
      expect(await notice(site.fixture)).toBe(503);
      const waiting = await stored(site.stub);
      expect(waiting.keys).toContain(NOTICE_KEY);
      expect(waiting.alarm).not.toBeNull();
      if (evict) await hibernate(site.stub);
      failing.on = false;

      await runAlarm(site.stub);

      expect(await stored(site.stub)).toEqual(EMPTY);
    },
    EVICTION_TIMEOUT,
  );

  it("keeps everything, clears the record and goes on as usual when the row is present", async () => {
    const site = await editedSite("notice-kept");
    const read = { fails: true };
    await answerRowRead(site.stub, async () => {
      if (read.fails) throw new Error("D1 unavailable");
      return { found: 1 };
    });
    await notice(site.fixture);
    await closesHandled(site);
    const before = (await stored(site.stub)).keys.filter((key) => key !== NOTICE_KEY);
    read.fails = false;
    const phases = await countPhases(site.stub);

    await runAlarm(site.stub);

    const { keys } = await stored(site.stub);
    expect(keys).toEqual(expect.arrayContaining(before));
    expect(keys).not.toContain(NOTICE_KEY);
    expect(phases.run).toBe(1);
  });

  it("tries again no sooner than a minute later, and still runs its phases, when the row is unread again", async () => {
    const site = await editedSite("notice-unread-twice");
    await answerRowRead(site.stub, async () => { throw new Error("D1 unavailable"); });
    await notice(site.fixture);
    await closesHandled(site);
    const phases = await countPhases(site.stub);
    await clearAlarm(site.stub);

    await runAlarm(site.stub);

    const after = await stored(site.stub);
    expect(phases.run).toBe(1);
    expect(after.keys).toEqual(expect.arrayContaining([NOTICE_KEY, "projectId"]));
    expect(after.alarm! - Date.now()).toBeGreaterThan(60_000);
  });

  it("tries again no sooner than a minute later, and runs no phase, when the deletion fails again", async () => {
    const site = await editedSite("notice-failed-twice");
    await deleteRows(site.fixture);
    await failDeleteAll(site.stub, { on: true });
    await notice(site.fixture);
    const phases = await countPhases(site.stub);
    await clearAlarm(site.stub);

    await runAlarm(site.stub);

    const after = await stored(site.stub);
    expect(phases.run).toBe(0);
    expect(after.keys).toContain(NOTICE_KEY);
    expect(after.alarm! - Date.now()).toBeGreaterThan(60_000);
  });

  it("fails, so that the runtime runs it again, when the record cannot be read", async () => {
    const site = await editedSite("notice-unreadable");
    await installProbe(site.stub, {
      calls: [],
      intercept: (operation, _phase, args, invoke) =>
        (operation === "get" && args[0] === NOTICE_KEY ? Promise.reject(new Error("storage unavailable")) : invoke()),
    });

    const failure = await runInDurableObject(site.stub, (instance) =>
      (instance as unknown as Internals).alarm().then(() => null, (err: unknown) => String(err)));

    expect(failure).toContain("notice");
    expect((await stored(site.stub)).keys).toContain("projectId");
  });
});

describe("a count of the site's row that never answers", () => {
  it("leaves the record and its alarm standing, is answered within seconds, and is completed by an alarm", async () => {
    const site = await editedSite("count-hangs");
    await deleteRows(site.fixture);
    const count = { hangs: true, asked: false };
    let before: { notice: unknown; alarm: number | null } | null = null;
    let ctx!: DurableObjectState;
    await runInDurableObject(site.stub, (_instance, state) => { ctx = state; });
    await answerRowRead(site.stub, async () => {
      before ??= { notice: await ctx.storage.get(NOTICE_KEY), alarm: await ctx.storage.getAlarm() };
      if (count.hangs) await new Promise(() => {});
      return { found: 0 };
    });
    const started = Date.now();

    expect(await notice(site.fixture)).toBe(503);

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(before!.notice).toBe(site.fixture.projectId);
    expect(before!.alarm).not.toBeNull();
    const waiting = await stored(site.stub);
    expect(waiting.keys).toEqual(expect.arrayContaining([NOTICE_KEY, "projectId"]));
    expect(waiting.alarm).not.toBeNull();
    await closesHandled(site);
    count.hangs = false;
    await runAlarm(site.stub);
    expect(await stored(site.stub)).toEqual(EMPTY);
  }, EVICTION_TIMEOUT);
});

describe("a site whose row is back after a failed deletion", () => {
  it.each([["a second notice", "notice"], ["an alarm", "alarm"]] as const)(
    "is kept, and serves its drafts again, when %s asks",
    async (_label, by) => {
      const site = await editedSite("row-back");
      const failing = { on: true };
      await failDeleteAll(site.stub, failing);
      const count = { found: 0 };
      await answerRowRead(site.stub, async () => count);
      expect(await notice(site.fixture)).toBe(503);
      const before = (await stored(site.stub)).keys.filter((key) => key !== NOTICE_KEY);
      expect(before).toEqual(expect.arrayContaining(["log:0:000000000000001", "projectId"]));
      failing.on = false;
      count.found = 1;

      // The object restarts, so neither call is answered.
      if (by === "notice") await expect(notice(site.fixture)).rejects.toThrow();
      else await expect(runAlarm(site.stub)).rejects.toThrow();

      // The restart broke the first stub.
      touched.delete(site.stub);
      const stub = stubFor(site.fixture.projectId);
      touched.add(stub);
      const after = await stored(stub);
      expect(after.keys).toEqual(expect.arrayContaining(before));
      expect(after.keys).not.toContain(NOTICE_KEY);
      expect(after.alarm! - Date.now()).toBeLessThanOrEqual(30_000);
      expect(await notice(site.fixture)).toBe(200);
      const again = await openSocket(site.fixture, "0");
      const doc = new Y.Doc();
      Y.applyUpdate(doc, await drainAcceptanceFrames(again));
      expect(titleOf(doc)).toBe("Site one");
    },
    EVICTION_TIMEOUT,
  );
});

describe("a site whose row is back when storage refuses to tidy up", () => {
  it.each(["delete", "sync"] as const)("still restarts, and serves its drafts again, when %s is refused", async (operation) => {
    const site = await editedSite("row-back-refused");
    await failDeleteAll(site.stub, { on: true });
    const count = { found: 0 };
    await answerRowRead(site.stub, async () => count);
    expect(await notice(site.fixture)).toBe(503);
    await refuseHeld(site.stub, operation);
    count.found = 1;

    await expect(runAlarm(site.stub)).rejects.toThrow();

    touched.delete(site.stub);
    touched.add(stubFor(site.fixture.projectId));
    const again = await openSocket(site.fixture, "0");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await drainAcceptanceFrames(again));
    expect(titleOf(doc)).toBe("Site one");
    expect(await notice(site.fixture)).toBe(200);
    expect((await stored(stubFor(site.fixture.projectId))).keys).not.toContain(NOTICE_KEY);
  }, EVICTION_TIMEOUT);
});

describe("a retry that cannot be recorded", () => {
  it.each([["the deletion fails again", 0], ["the row is unread again", null]] as const)(
    "fails the alarm, so that the runtime runs it again, when %s",
    async (_label, found) => {
      const site = await editedSite("retry-unrecorded");
      if (found === 0) await failDeleteAll(site.stub, { on: true });
      await answerRowRead(site.stub, async () => (found === null ? null : { found }));
      expect(await notice(site.fixture)).toBe(503);
      await closesHandled(site);
      await clearAlarm(site.stub);
      await installProbe(site.stub, {
        calls: [],
        intercept: (operation, _phase, args, invoke) =>
          (operation === "deleteAll" || (operation === "put" && args[0] === NOTICE_KEY)
            ? Promise.reject(new Error("storage unavailable")) : invoke()),
      });
      // The storage of a site known to be gone is held with the first probe on it.
      if (found === 0) await refuseHeld(site.stub, "put");

      const failure = await runInDurableObject(site.stub, (instance) =>
        (instance as unknown as Internals).alarm().then(() => null, (err: unknown) => String(err)));

      expect(failure).toContain("notice");
    },
  );
});

/** The object's methods for a Worker bound to it, called through the binding. */
const bound = (stub: DurableObjectStub) =>
  stub as unknown as { holdsStorage(): Promise<boolean>; receiveDeletion(projectId: number): Promise<string> };

describe("the methods for a Worker bound to the object", () => {
  it.each([["an existing", false], ["a deleted", true]])("holdsStorage changes nothing for %s site", async (_label, gone) => {
    const site = await editedSite("look");
    if (gone) await deleteRows(site.fixture);
    await closesHandled(site);
    await hibernate(site.stub);
    const before = await stored(site.stub);
    await hibernate(site.stub);
    const calls: ProbeCall[] = [];
    await installProbe(site.stub, { calls, intercept: (_operation, _phase, _args, invoke) => invoke() });

    expect(await bound(site.stub).holdsStorage()).toBe(true);

    // None of the object's other work, all of which reads through the probe.
    expect(calls).toEqual([]);
    expect(await stored(site.stub)).toEqual(before);
    await runInDurableObject(site.stub, (instance) => {
      expect(instance as unknown as { docLoaded: boolean; projectId: number | null })
        .toMatchObject({ docLoaded: false, projectId: null });
    });
  }, EVICTION_TIMEOUT);

  it("holdsStorage answers false, and writes nothing, for an object never used", async () => {
    const stub = stubFor(987_654_321);
    expect(await bound(stub).holdsStorage()).toBe(false);
    expect(await stored(stub)).toEqual(EMPTY);
  });

  it("receiveDeletion keeps everything when the row is present", async () => {
    const site = await editedSite("rpc-present");
    const before = await stored(site.stub);
    expect(await bound(site.stub).receiveDeletion(site.fixture.projectId)).toBe("kept");
    const { keys } = await stored(site.stub);
    expect(keys).toEqual(expect.arrayContaining(before.keys));
    expect(keys).not.toContain(NOTICE_KEY);
  });

  it("receiveDeletion empties the storage when the row is absent, and holdsStorage then answers false", async () => {
    const site = await editedSite("rpc-absent");
    await deleteRows(site.fixture);
    expect(await bound(site.stub).receiveDeletion(site.fixture.projectId)).toBe("deleted");
    expect(await stored(site.stub)).toEqual(EMPTY);
    expect(await bound(site.stub).holdsStorage()).toBe(false);
  });

  it("receiveDeletion holds back what arrives while the row is counted", async () => {
    const site = await editedSite("rpc-gate");
    await deleteRows(site.fixture);
    const count = { asked: false, answered: false };
    await answerRowRead(site.stub, async () => {
      count.asked = true;
      while (!count.answered) await new Promise((resolve) => setTimeout(resolve, 5));
      return { found: 0 };
    });
    const outcome = bound(site.stub).receiveDeletion(site.fixture.projectId);
    await vi.waitFor(() => expect(count.asked).toBe(true));
    let arrived = false;
    const later = runInDurableObject(site.stub, () => { arrived = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(arrived).toBe(false);
    count.answered = true;
    expect(await outcome).toBe("deleted");
    await later;
  });
});

describe("a new site whose row cannot be counted", () => {
  it("admits its editor and keeps the edit", async () => {
    const fixture = await seedProject("new-uncounted");
    const stub = stubFor(fixture.projectId);
    touched.add(stub);
    await env.DB.prepare("INSERT INTO project_config (project_id, title, story_key) VALUES (?, 'Site', 'k')")
      .bind(fixture.projectId).run();
    let counts = 0;
    await answerRowRead(stub, async () => { counts += 1; throw new Error("D1 unavailable"); });

    const socket = await openSocket(fixture, "0");
    clientEdit(socket, await drainAcceptanceFrames(socket), appendTitle(" one"));

    await waitUntil(stub, (doc) => titleOf(doc) === "Site one");
    expect(counts).toBeGreaterThan(0);
    const { keys } = await stored(stub);
    expect(keys).toContain("log:0:000000000000001");
    expect(keys).not.toContain("projectId");
  });
});

describe("a halt while a notice waits for its alarm", () => {
  it.each([["the same", false], ["a new", true]])("leaves the alarm standing, in %s instance", async (_label, evict) => {
    const site = await editedSite("notice-halt");
    await answerRowRead(site.stub, async () => { throw new Error("D1 unavailable"); });
    await notice(site.fixture);
    await closesHandled(site);
    if (evict) await hibernate(site.stub);
    await runInDurableObject(site.stub, (_i, state) => state.storage.setAlarm(Date.now() + 600_000));

    await runInDurableObject(site.stub, async (instance) => {
      (instance as unknown as { enterHalt(reason: string, generation: number): void }).enterHalt("fence_refused", 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect((await stored(site.stub)).alarm).not.toBeNull();
  }, EVICTION_TIMEOUT);
});

describe("a notice that cannot be recorded", () => {
  it("is answered as a failure, logged, and deletes nothing", async () => {
    const site = await editedSite("notice-unrecorded");
    await answerRowRead(site.stub, async () => { throw new Error("D1 unavailable"); });
    await installProbe(site.stub, {
      calls: [],
      intercept: (operation, _phase, args, invoke) =>
        (operation === "put" && args[0] === NOTICE_KEY ? Promise.reject(new Error("storage unavailable")) : invoke()),
    });
    const said = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await notice(site.fixture)).toBe(503);

    expect(said.mock.calls.some(([line]) => String(line).includes("could not be recorded"))).toBe(true);
    const { keys } = await stored(site.stub);
    expect(keys).toContain("projectId");
    expect(keys).not.toContain(NOTICE_KEY);
  });
});

describe("the record around the deletion", () => {
  it("is needed first: nothing is deleted when it cannot be written, even with the row absent", async () => {
    const site = await editedSite("unrecorded-absent");
    await deleteRows(site.fixture);
    await installProbe(site.stub, {
      calls: [],
      intercept: (operation, _phase, args, invoke) =>
        (operation === "put" && args[0] === NOTICE_KEY ? Promise.reject(new Error("storage unavailable")) : invoke()),
    });

    expect(await notice(site.fixture)).toBe(503);

    expect((await stored(site.stub)).keys).toContain("projectId");
  });

  it("is written again when a deletion that failed had removed it", async () => {
    const site = await editedSite("record-removed");
    await deleteRows(site.fixture);
    let ctx!: DurableObjectState;
    await runInDurableObject(site.stub, (_instance, state) => { ctx = state; });
    await installProbe(site.stub, {
      calls: [],
      intercept: async (operation, _phase, _args, invoke) => {
        if (operation !== "deleteAll") return await invoke();
        await ctx.storage.delete(NOTICE_KEY);
        throw new Error("storage unavailable");
      },
    });

    expect(await notice(site.fixture)).toBe(503);

    const waiting = await stored(site.stub);
    expect(waiting.keys).toContain(NOTICE_KEY);
    expect(waiting.alarm).not.toBeNull();
  });
});

describe("a save held open in D1 when the notice arrives", () => {
  it.each([["inside the gate", "forceSnapshot"], ["outside it", "snapshotToD1"]] as const)(
    "leaves nothing behind once it goes on, %s",
    async (_label, save) => {
      const site = await editedSite("held-save");
      // Flags, polled inside the object: a promise settled from the test would
      // resume the save outside the object's own context.
      const progress = { reached: false, released: false, done: false };
      const started = runInDurableObject(site.stub, (instance) => {
        const internals = instance as unknown as Internals & { forceSnapshot(): Promise<void> };
        const inner = internals.env.DB;
        const DB = {
          prepare: (sql: string) => inner.prepare(sql),
          batch: async (statements: D1PreparedStatement[]) => {
            progress.reached = true;
            while (!progress.released) await new Promise((resolve) => setTimeout(resolve, 5));
            return await inner.batch(statements);
          },
        };
        internals.env = { ...internals.env, DB: DB as unknown as D1Database };
        void internals[save]().catch(() => {}).finally(() => { progress.done = true; });
      });
      await vi.waitFor(() => expect(progress.reached).toBe(true));
      await deleteRows(site.fixture);

      const answer = notice(site.fixture);
      await new Promise((resolve) => setTimeout(resolve, 100));
      progress.released = true;

      expect(await answer).toBe(200);
      await started;
      await vi.waitFor(() => expect(progress.done).toBe(true));
      await closesHandled(site);
      expect(await stored(site.stub)).toEqual(EMPTY);
    },
  );
});
