/**
 * What is reported to the load counter, and what is not: the rate of a site's
 * reports, who is counted, which refusals count and how often, and that a
 * counter that fails changes nothing for whoever is waiting.
 *
 * The collaboration object's own calls are tested on the real object in
 * tests/workers/load-report.test.ts, and the publish action's in
 * tests/_app.publish.action.test.ts.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FAILED_PUBLISH_CODES, SiteReporter, readLoad, reportFailedPublish, reportRefused, sendLoad,
} from "~/lib/load-report";
import { ProjectCollaborationDO } from "../workers/collaboration";
import { SiteLoad } from "../workers/site-load";
import type { LoadReport } from "../workers/load-state";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} },
}));

const MINUTE = 60_000;
const overloaded = () => new Error("Failed query", { cause: new Error("D1_ERROR: D1 DB is overloaded.") });

function counter(report: (r: LoadReport) => Promise<void> = async () => {}) {
  const sent: LoadReport[] = [];
  const stub = { report: (r: LoadReport) => { sent.push(r); return report(r); }, read: vi.fn() };
  const env = { LOAD: { idFromName: (name: string) => name, get: () => stub } } as unknown as Env;
  return { env, sent, stub };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("SiteReporter", () => {
  it("is due once a minute, and at once when the last person leaves", () => {
    const reporter = new SiteReporter();
    expect(reporter.due(0, 1)).toBe(true);
    expect(reporter.due(MINUTE - 1, 5)).toBe(false);
    expect(reporter.due(MINUTE - 1, 0)).toBe(true);
    expect(reporter.due(MINUTE - 1, 0)).toBe(false);
    expect(reporter.due(MINUTE, 2)).toBe(true);
  });
});

describe("sendLoad", () => {
  const report: LoadReport = { kind: "refused" };

  it("hands the pending report to waitUntil", async () => {
    const { env, sent } = counter();
    const held: Promise<unknown>[] = [];
    sendLoad(env, (p) => held.push(p), report);
    expect(sent).toEqual([report]);
    await Promise.all(held);
    expect(held).toHaveLength(1);
  });

  it("does nothing without the binding", () => {
    const waitUntil = vi.fn();
    sendLoad({} as Env, waitUntil, report);
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("never throws or rejects, however the counter fails", async () => {
    const held: Promise<unknown>[] = [];
    const keep = (p: Promise<unknown>) => { held.push(p); };
    sendLoad(counter(async () => { throw new Error("down"); }).env, keep, report);
    sendLoad(counter(() => { throw new Error("down at once"); }).env, keep, report);
    sendLoad({ LOAD: { idFromName: () => { throw new Error("no id"); } } } as unknown as Env, keep, report);
    sendLoad(counter().env, () => { throw new Error("no context"); }, report);
    await expect(Promise.all(held)).resolves.toBeDefined();
  });
});

describe("a request the database refused", () => {
  it("counts once, however many of its loaders failed", () => {
    const { env, sent } = counter();
    const request = { env, ctx: { waitUntil: vi.fn() } };
    reportRefused(request, overloaded());
    reportRefused(request, overloaded());
    expect(sent).toEqual([{ kind: "refused" }]);
    reportRefused({ env, ctx: { waitUntil: vi.fn() } }, overloaded());
    expect(sent).toHaveLength(2);
  });

  it("does not count another error, and accepts a request with no context", () => {
    const { env, sent } = counter();
    reportRefused({ env }, new Error("something else"));
    reportRefused(undefined, overloaded());
    expect(sent).toEqual([]);
    reportRefused({ env }, overloaded());
    expect(sent).toHaveLength(1);
  });

  it("an overload in a loader counts once, and the error is logged as React Router logs it by default", async () => {
    vi.stubEnv("MODE", "production");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { handleError } = await import("~/entry.server");
    const { env, sent } = counter();
    const args = (signal?: AbortSignal) => ({
      request: new Request("https://compositor.test/x", { signal }), params: {},
      context: { cloudflare: { env, ctx: { waitUntil: vi.fn() } } },
    }) as unknown as Parameters<typeof handleError>[1];
    const thrown = overloaded();
    handleError(thrown, args());
    expect(sent).toEqual([{ kind: "refused" }]);
    expect(logged.mock.calls).toEqual([[thrown]]);

    // A route error response is logged as the error inside it.
    const inner = new Error("inner");
    handleError({ status: 404, statusText: "", internal: true, data: "", error: inner }, args());
    expect(logged.mock.calls[1]).toEqual([inner]);

    // An aborted request is not logged, and its refusal still counts.
    const gone = new AbortController();
    gone.abort();
    handleError(overloaded(), args(gone.signal));
    expect(logged).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(2);

    vi.stubEnv("MODE", "test");
    handleError(new Error("quiet"), args());
    expect(logged).toHaveBeenCalledTimes(2);
  });
});

describe("a failed publish", () => {
  it("publish_failed and snapshot_unreachable count; stale_head and validation_blocked do not", () => {
    const { env, sent } = counter();
    const publish = (error: string) => reportFailedPublish({ env }, { ok: false, intent: "publish", error });
    publish("stale_head");
    publish("validation_blocked");
    publish("operation_in_progress");
    publish("changed_during_publish");
    expect(sent).toEqual([]);
    publish("publish_failed");
    publish("snapshot_unreachable");
    expect(sent).toEqual([{ kind: "publish_failed" }, { kind: "publish_failed" }]);
  });

  it("counts publishes only, and only those that failed", () => {
    const { env, sent } = counter();
    reportFailedPublish({ env }, { ok: false, intent: "run-validation", error: "publish_failed" });
    reportFailedPublish({ env }, { ok: true, intent: "publish" });
    reportFailedPublish({ env }, undefined);
    expect(sent).toEqual([]);
    expect(FAILED_PUBLISH_CODES.has("snapshot_failed")).toBe(true);
  });
});

describe("readLoad", () => {
  it("answers null when LOAD is absent, fails, or never answers", async () => {
    expect(await readLoad({} as Env)).toBeNull();
    const failing = counter();
    failing.stub.read.mockRejectedValue(new Error("down"));
    expect(await readLoad(failing.env)).toBeNull();
    const silent = counter();
    silent.stub.read.mockReturnValue(new Promise(() => {}));
    const answer = readLoad(silent.env);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await answer).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** A socket with an attachment that outlives the object, as a hibernated one does. */
function socket(userId: number, extra: Record<string, unknown> = {}) {
  let held: unknown = { userId, ...extra };
  return {
    readyState: WebSocket.OPEN as number,
    deserializeAttachment: () => structuredClone(held),
    serializeAttachment: (value: unknown) => { held = structuredClone(value); },
  };
}
type Fake = ReturnType<typeof socket>;

function site(sockets: Fake[], env: Env) {
  return new SiteLoad({
    env: () => env, siteId: () => 7, waitUntil: () => {},
    sockets: () => sockets as unknown as WebSocket[],
  });
}
const ws = (s: Fake) => s as unknown as WebSocket;

describe("SiteLoad: people", () => {
  it("one person with two tabs counts once", () => {
    const { env, sent } = counter();
    const closed = socket(3);
    closed.readyState = WebSocket.CLOSED;
    site([socket(1), socket(1), socket(2), closed, socket(4, { removed: true })], env).joined();
    expect(sent).toEqual([{ kind: "site", siteId: 7, people: 2 }]);
  });

  it("ten edits in a minute send one report", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    for (let i = 0; i < 10; i++) {
      load.changed();
      vi.advanceTimersByTime(5_000);
    }
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    load.changed();
    expect(sent).toHaveLength(2);
  });

  it("ten edits in a minute send one report when the object leaves memory between them", () => {
    const { env, sent } = counter();
    const sockets = [socket(1), socket(2)];
    for (let i = 0; i < 10; i++) {
      site(sockets, env).changed();
      vi.advanceTimersByTime(5_000);
    }
    expect(sent).toHaveLength(1);
  });

  it("reports a count that changed within the minute at the next alarm that finds it due", () => {
    const { env, sent } = counter();
    const sockets = [socket(1)];
    const load = site(sockets, env);
    load.joined();
    sockets.push(socket(2));
    load.joined();
    vi.advanceTimersByTime(30_000);
    load.tick();
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(30_000);
    load.tick();
    expect(sent[1]).toEqual({ kind: "site", siteId: 7, people: 2 });
    vi.advanceTimersByTime(60_000);
    load.tick();
    expect(sent).toHaveLength(2);
  });

  it("tells the counter at once that nobody is left", () => {
    const { env, sent } = counter();
    const sockets = [socket(1)];
    const load = site(sockets, env);
    load.joined();
    load.left(ws(sockets[0]));
    expect(sent[1]).toEqual({ kind: "site", siteId: 7, people: 0 });
  });

  it("does not bring back a site where nothing has changed for ten minutes when one of its readers leaves", () => {
    const { env, sent } = counter();
    const sockets = [socket(1), socket(2), socket(3)];
    const load = site(sockets, env);
    load.joined();
    vi.advanceTimersByTime(10 * MINUTE);
    load.left(ws(sockets.pop()!));
    load.tick();
    expect(sent).toHaveLength(1);
    load.changed();
    expect(sent[1]).toEqual({ kind: "site", siteId: 7, people: 2 });
  });

  it("sends the time a save took with the next report", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    load.joined();
    load.saveEnded("retried", 240);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(MINUTE);
    load.tick();
    expect(sent[1]).toEqual({ kind: "site", siteId: 7, people: 1, savesMs: [240] });
    vi.advanceTimersByTime(MINUTE);
    load.changed();
    expect(sent[2]).toEqual({ kind: "site", siteId: 7, people: 1 });
  });
});

describe("SiteLoad: several saves between two reports", () => {
  it("sends the time of each, the latest 20 at most", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    load.joined();
    for (const ms of [900, 900, 10]) load.saveEnded("retried", ms);
    vi.advanceTimersByTime(MINUTE);
    load.tick();
    expect(sent[1]).toEqual({ kind: "site", siteId: 7, people: 1, savesMs: [900, 900, 10] });
    for (let ms = 1; ms <= 25; ms++) load.saveEnded("retried", ms);
    vi.advanceTimersByTime(MINUTE);
    load.tick();
    expect(sent[2]).toMatchObject({ savesMs: Array.from({ length: 20 }, (_, i) => i + 6) });
  });

  it("keeps the times of a report that was not taken, with those that came after it", async () => {
    let down = true;
    const { env, sent } = counter(async () => { if (down) throw new Error("down"); });
    const load = site([socket(1)], env);
    load.saveEnded("retried", 900);
    load.joined();
    load.saveEnded("retried", 10);
    await vi.advanceTimersByTimeAsync(0);
    down = false;
    load.tick();
    expect(sent[1]).toMatchObject({ savesMs: [900, 10] });
  });
});

describe("SiteLoad: the counter it reports to", () => {
  it("does not count the people for an edit within the minute", () => {
    const { env } = counter();
    const sockets = vi.fn(() => [socket(1)] as unknown as WebSocket[]);
    const load = new SiteLoad({ env: () => env, siteId: () => 7, waitUntil: () => {}, sockets });
    load.joined();
    sockets.mockClear();
    load.changed();
    load.changed();
    expect(sockets).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MINUTE);
    load.changed();
    expect(sockets).toHaveBeenCalled();
  });

  /** An environment that gives a new stub each time, whose reports fail while `down`. */
  function stubs() {
    const state = { down: false };
    const made: LoadReport[][] = [];
    const get = () => {
      const sent: LoadReport[] = [];
      made.push(sent);
      return { report: async (r: LoadReport) => { sent.push(r); if (state.down) throw new Error("down"); } };
    };
    return { state, made, env: { LOAD: { idFromName: () => "id", get } } as unknown as Env };
  }

  it("keeps one stub for its reports, and takes another after a failure", async () => {
    const { state, made, env } = stubs();
    const load = site([socket(1)], env);
    load.joined();
    load.refused(overloaded());
    expect(made.map((sent) => sent.length)).toEqual([2]);
    state.down = true;
    load.refused(overloaded());
    load.refused(overloaded());
    await vi.advanceTimersByTimeAsync(0);
    state.down = false;
    load.refused(overloaded());
    load.refused(overloaded());
    expect(made.map((sent) => sent.length)).toEqual([4, 2]);
  });

  it("sends a count that was not taken, and its save's time, at the next alarm, once an alarm", async () => {
    const { state, made, env } = stubs();
    const sockets = [socket(1)];
    state.down = true;
    const load = site(sockets, env);
    load.saveEnded("asked", 240);
    load.joined();
    await vi.advanceTimersByTimeAsync(5_000);
    load.changed();
    expect(made.flat()).toHaveLength(1);
    load.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(made.flat()).toHaveLength(2);
    state.down = false;
    // An instance that starts again finds the count still owed.
    site(sockets, env).tick();
    await vi.advanceTimersByTimeAsync(0);
    load.tick();
    expect(made.flat()[1]).toEqual({ kind: "site", siteId: 7, people: 1, savesMs: [240] });
    expect(made.flat()[2]).toEqual({ kind: "site", siteId: 7, people: 1 });
  });

  it("does not send again a count that a later one has replaced", async () => {
    const { env, sent, stub } = counter();
    const refuse: Array<(err: Error) => void> = [];
    stub.report = (r) => { sent.push(r); return new Promise((_, reject) => refuse.push(reject)); };
    const load = site([socket(1)], env);
    load.joined();
    vi.advanceTimersByTime(MINUTE);
    load.changed();
    refuse[0](new Error("late"));
    await vi.advanceTimersByTimeAsync(0);
    load.tick();
    expect(sent).toHaveLength(2);
  });

  it("sends the 0 that was not taken at the next alarm", async () => {
    const { state, made, env } = stubs();
    const sockets = [socket(1)];
    const load = site(sockets, env);
    load.joined();
    state.down = true;
    load.left(ws(sockets.pop()!));
    await vi.advanceTimersByTimeAsync(0);
    state.down = false;
    load.tick();
    expect(made.flat().at(-1)).toEqual({ kind: "site", siteId: 7, people: 0 });
    expect(made.flat()).toHaveLength(3);
  });
});

describe("SiteLoad: refusals", () => {
  const refusals = (sent: LoadReport[]) => sent.filter((r) => r.kind === "refused").length;

  it("a retried save that then lands is not a refusal", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    load.saveEnded("retried", null, overloaded());
    load.saveEnded("retried", 20);
    load.saveEnded("retried", null, overloaded());
    expect(refusals(sent)).toBe(0);
  });

  it("counts a save whose retry is refused, and no more than once a minute while that lasts", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    for (let i = 0; i < 6; i++) {
      load.saveEnded("retried", null, overloaded());
      vi.advanceTimersByTime(2_000);
    }
    expect(refusals(sent)).toBe(1);
    vi.advanceTimersByTime(MINUTE);
    load.saveEnded("retried", null, overloaded());
    expect(refusals(sent)).toBe(2);
  });

  it("remembers the first refusal when the object leaves memory before the retry", () => {
    const { env, sent } = counter();
    const sockets = [socket(1)];
    site(sockets, env).saveEnded("retried", null, overloaded());
    site(sockets, env).saveEnded("retried", null, overloaded());
    expect(refusals(sent)).toBe(1);
  });

  it("counts a save nothing repeats at once, and one somebody asked for each time", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    load.saveEnded("last", null, overloaded());
    expect(refusals(sent)).toBe(1);
    load.saveEnded("asked", null, overloaded());
    load.saveEnded("asked", null, overloaded());
    expect(refusals(sent)).toBe(3);
  });

  it("leaves a save its caller tries again to the caller, but counts a row it went on without", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    load.saveEnded("tried", null, overloaded());
    expect(refusals(sent)).toBe(0);
    load.rowRefused(overloaded());
    load.saveEnded("tried", 20);
    expect(refusals(sent)).toBe(1);
  });

  it("counts one error once, whoever reports it", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    const err = overloaded();
    load.saveEnded("asked", null, err);
    load.refused(err);
    expect(refusals(sent)).toBe(1);
  });

  it("counts a save that landed without a row the database refused", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    load.rowRefused(overloaded());
    load.rowRefused(overloaded());
    load.saveEnded("asked", 20);
    expect(refusals(sent)).toBe(1);
    load.saveEnded("asked", 20);
    expect(refusals(sent)).toBe(1);
  });

  it("an edit's records and its save, both refused within a minute, count once", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    load.recordsEnded(overloaded());
    load.recordsEnded(overloaded());
    load.saveEnded("retried", null, overloaded());
    load.saveEnded("retried", null, overloaded());
    expect(refusals(sent)).toBe(1);
  });

  it("records refused once and then taken are not a refusal, nor is any other error", () => {
    const { env, sent } = counter();
    const load = site([socket(1)], env);
    load.recordsEnded(overloaded());
    load.recordsEnded();
    load.recordsEnded(overloaded());
    load.recordsEnded(new Error("SQLITE_CONSTRAINT"));
    load.saveEnded("asked", null, new Error("SQLITE_CONSTRAINT"));
    load.refused(new Error("other"));
    expect(refusals(sent)).toBe(0);
  });

  it("never throws, whatever the sockets do", () => {
    const { env } = counter();
    const load = new SiteLoad({
      env: () => env, siteId: () => 7, waitUntil: () => {}, sockets: () => { throw new Error("gone"); },
    });
    expect(() => {
      load.joined(); load.changed(); load.tick(); load.left({} as WebSocket);
      load.saveEnded("retried", 1); load.recordsEnded(overloaded());
    }).not.toThrow();
  });
});

describe("the load of a document that a wake starts", () => {
  it("is not a refusal; the load that a person joining asks for next is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { env, sent } = counter();
    const held = { ...socket(1, { projectId: 7, generation: 0 }), close: vi.fn(), send: vi.fn() };
    let gate: Promise<unknown> = Promise.resolve();
    const refuse = () => Promise.reject(overloaded());
    const statement = { bind: () => statement, first: refuse, all: refuse, run: refuse };
    const ctx = {
      getWebSockets: () => [held],
      blockConcurrencyWhile: (step: () => Promise<unknown>) => (gate = step()),
      waitUntil: () => {},
      storage: {
        get: async (key: string) => (key === "docGeneration" ? 0 : undefined),
        put: async () => {}, list: async () => new Map(), delete: async () => 0,
        getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {},
      },
    };
    const object = new ProjectCollaborationDO(
      ctx as unknown as DurableObjectState, { ...env, DB: { prepare: () => statement } } as unknown as Env,
    );
    await gate;
    expect(held.close).toHaveBeenCalled();
    expect(sent).toEqual([]);
    await expect((object as unknown as { ensureDocLoaded(): Promise<void> }).ensureDocLoaded()).rejects.toThrow();
    expect(sent).toEqual([{ kind: "refused" }]);
  });
});
