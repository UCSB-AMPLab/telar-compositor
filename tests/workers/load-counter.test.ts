/**
 * The load counter, inside workerd: what it keeps in its own storage, what it
 * writes to the main database once an hour, and the notices it sends.
 *
 * The clock is set, not waited for. It starts years ahead, so that an alarm the
 * object sets never comes due by itself and runs only when a test runs it.
 * Storage is shared across this project's files, so each test has a counter and
 * a span of days of its own.
 *
 * @version v1.6.0-beta
 */

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadCounter } from "../../workers/load-counter";
import { HOUR_MS, MINUTE_MS } from "../../workers/load-state";
import { hibernate } from "./helpers/hibernate";

type Stub = DurableObjectStub<LoadCounter>;

let nth = 0;
let start: number;
let counter: Stub;
let posted: string[];
let slackStatus: number;

const at = (ms: number) => vi.setSystemTime(start + ms);
const site = (siteId: number, people: number, saveMs?: number) =>
  counter.report({ kind: "site", siteId, people, ...(saveMs === undefined ? {} : { savesMs: [saveMs] }) });
const hourName = (ms: number) => new Date(start + ms).toISOString().slice(0, 13);
const alarmAt = () => runInDurableObject(counter, (_i, state) => state.storage.getAlarm());

/** Runs the alarm at each minute after `from`, up to and including `to`. */
async function minutes(from: number, to: number) {
  for (let m = from + 1; m <= to; m++) {
    at(m * MINUTE_MS);
    await runDurableObjectAlarm(counter);
  }
}

/** Replaces bindings on the running instance; an eviction undoes it. */
const withEnv = (changes: Partial<Env>) =>
  runInDurableObject(counter, (instance) => {
    const held = instance as unknown as { env: Env };
    held.env = { ...held.env, ...changes };
  });
const withSlack = () =>
  withEnv({ SLACK_WEBHOOK_URL: "https://hooks.example/x", COMPOSITOR_URL: "https://compositor.example" });

const rowsFrom = async (ms: number, to: number) =>
  (
    await env.DB.prepare("SELECT * FROM stat_load_hours WHERE hour >= ? AND hour <= ? ORDER BY hour")
      .bind(hourName(ms), hourName(to))
      .all()
  ).results;

beforeEach(() => {
  nth++;
  start = Date.UTC(2040, 0, 1 + nth * 10, 9);
  counter = env.LOAD!.get(env.LOAD!.idFromName(`load-test-${nth}`));
  posted = [];
  slackStatus = 200;
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    posted.push(JSON.parse(String(init?.body)).text);
    return new Response("", { status: slackStatus });
  });
  at(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LoadCounter", () => {
  it("starts empty", async () => {
    const view = await counter.read();
    expect(view).toMatchObject({
      state: "normal",
      editing: 0,
      refused24h: 0,
      failedPublishes24h: 0,
      saveMs: null,
      highestToday: 0,
    });
    expect(view.series.every((point) => point.editing === 0)).toBe(true);
    expect(await alarmAt()).toBeNull();
  });

  it("adds up the sites' latest counts", async () => {
    await site(1, 120);
    await site(2, 79);
    expect(await counter.read()).toMatchObject({ editing: 199, state: "normal" });
    await site(2, 80);
    expect(await counter.read()).toMatchObject({ editing: 200, state: "busy" });
    await site(1, 0);
    expect(await counter.read()).toMatchObject({ editing: 80, highestToday: 200 });
  });

  it("a site silent for 10 minutes is not counted", async () => {
    await site(1, 3);
    at(5 * MINUTE_MS);
    await site(2, 4);
    at(10 * MINUTE_MS - 1);
    expect((await counter.read()).editing).toBe(7);
    at(10 * MINUTE_MS);
    expect((await counter.read()).editing).toBe(4);
  });

  it("counts refusals and failed publishes over 24 hours, and shows the highest in the series", async () => {
    await counter.report({ kind: "refused" });
    await counter.report({ kind: "refused" });
    await counter.report({ kind: "publish_failed" });
    await site(1, 6);
    const view = await counter.read();
    expect(view).toMatchObject({ state: "refusing", refused24h: 2, failedPublishes24h: 1 });
    expect(view.series).toHaveLength(144);
    expect(view.series[143].editing).toBe(6);
    at(24 * HOUR_MS + MINUTE_MS);
    expect(await counter.read()).toMatchObject({ state: "normal", refused24h: 0, failedPublishes24h: 0 });
  });

  it("gives the median save of the last hour", async () => {
    for (const ms of [40, 50, 900]) await site(1, 1, ms);
    expect((await counter.read()).saveMs).toBe(50);
    at(HOUR_MS + MINUTE_MS);
    expect((await counter.read()).saveMs).toBeNull();
  });

  // Neither the first save alone nor the last alone gives the median of both.
  it.each([[[10, 900, 900]], [[900, 900, 10]]])("counts each save of one report: %j", async (savesMs) => {
    await counter.report({ kind: "site", siteId: 1, people: 1, savesMs });
    expect((await counter.read()).saveMs).toBe(900);
  });

  it("keeps counts across an eviction", async () => {
    await site(1, 5, 70);
    await counter.report({ kind: "refused" });
    await counter.report({ kind: "publish_failed" });
    const before = await counter.read();
    expect(before.editing).toBe(5);
    await hibernate(counter);
    expect(await counter.read()).toEqual(before);
  });

  it("writes one row per hour, and the same hour twice gives one row", async () => {
    await site(1, 5, 40);
    at(20 * MINUTE_MS);
    await site(1, 9, 60);
    await counter.report({ kind: "refused" });
    await counter.report({ kind: "publish_failed" });
    at(HOUR_MS - 1);
    await runDurableObjectAlarm(counter);
    expect(await rowsFrom(0, HOUR_MS)).toEqual([]);

    at(HOUR_MS);
    await runDurableObjectAlarm(counter);
    const row = { hour: hourName(0), most_editing: 9, refused: 1, failed_publishes: 1, save_ms: 50 };
    expect(await rowsFrom(0, HOUR_MS)).toEqual([row]);

    // An alarm that is repeated after its write but before its own record of it.
    await runInDurableObject(counter, (_i, state) => {
      state.storage.sql.exec("DELETE FROM kept WHERE key = 'written_hour'");
      return state.storage.setAlarm(start + 2 * HOUR_MS);
    });
    await runDurableObjectAlarm(counter);
    expect(await rowsFrom(0, HOUR_MS)).toEqual([row]);
    // The second write was accepted, not refused and held for a retry.
    const writtenHour = await runInDurableObject(counter, (_i, state) =>
      state.storage.sql.exec("SELECT value FROM kept WHERE key = 'written_hour'").one().value,
    );
    expect(Number(writtenHour)).toBe(start / HOUR_MS);
  });

  it("a refused D1 write keeps the hour for the next alarm", async () => {
    await site(1, 5);
    const refuse = () => {
      throw new Error("D1_ERROR: D1 DB is overloaded.");
    };
    await withEnv({ DB: { prepare: refuse, batch: refuse } as unknown as D1Database });
    at(HOUR_MS);
    await runDurableObjectAlarm(counter);
    expect(await rowsFrom(0, HOUR_MS)).toEqual([]);
    expect(await alarmAt()).toBe(start + HOUR_MS + MINUTE_MS);

    await withEnv({ DB: env.DB });
    at(HOUR_MS + MINUTE_MS);
    await runDurableObjectAlarm(counter);
    expect(await rowsFrom(0, HOUR_MS)).toMatchObject([{ hour: hourName(0), most_editing: 5 }]);
  });

  it("drops samples after 48 hours, and then sets no alarm", async () => {
    const samples = () =>
      runInDurableObject(counter, (_i, state) => [
        ...state.storage.sql.exec("SELECT minute FROM minutes UNION ALL SELECT minute FROM saves"),
      ].length);
    await site(1, 5, 40);
    at(HOUR_MS);
    await runDurableObjectAlarm(counter);
    at(48 * HOUR_MS - MINUTE_MS);
    await runDurableObjectAlarm(counter);
    expect(await samples()).toBeGreaterThan(0);
    expect(await alarmAt()).toBe(start + 48 * HOUR_MS);
    at(49 * HOUR_MS);
    await runDurableObjectAlarm(counter);
    expect(await samples()).toBe(0);
    expect(await alarmAt()).toBeNull();
  });

  it("keeps an hour the database never took, past 48 hours", async () => {
    await site(1, 5);
    const refuse = () => {
      throw new Error("D1_ERROR: D1 DB is overloaded.");
    };
    await withEnv({ DB: { prepare: refuse } as unknown as D1Database });
    at(50 * HOUR_MS);
    await runDurableObjectAlarm(counter);
    await withEnv({ DB: env.DB });
    await runDurableObjectAlarm(counter);
    expect(await rowsFrom(0, HOUR_MS)).toMatchObject([{ most_editing: 5 }]);
  });

  it("brings a distant alarm forward when work starts again", async () => {
    await site(1, 5);
    at(20 * MINUTE_MS);
    await runDurableObjectAlarm(counter);
    expect(await alarmAt()).toBe(start + HOUR_MS);
    await site(1, 5);
    expect(await alarmAt()).toBe(start + 21 * MINUTE_MS);
  });

  it("sends one notice when refusals begin and one when they end", async () => {
    await withSlack();
    await Promise.all(Array.from({ length: 5 }, () => counter.report({ kind: "refused" })));
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    await minutes(0, 9);
    expect(posted).toHaveLength(1);
    await minutes(9, 15);
    expect(posted).toHaveLength(2);
    expect(posted[0]).toContain("is refusing work");
    expect(posted[1]).toContain("no longer refusing work");
    expect(posted[1]).toContain("https://compositor.example/r/load");
  });

  it("sends the busy notice from the minute's alarm, and once", async () => {
    await withSlack();
    await site(1, 200);
    await minutes(0, 5);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain("200 people are editing");
  });

  it("does not repeat a notice Slack refused within the hour, and sends no end for it", async () => {
    await withSlack();
    slackStatus = 500;
    await counter.report({ kind: "refused" });
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    await minutes(0, 20);
    expect(posted).toHaveLength(1);
  });

  it("a busy notice that fails late does not undo the refusal announced meanwhile", async () => {
    await withSlack();
    let busyMayFail = false;
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
      const text: string = JSON.parse(String(init?.body)).text;
      posted.push(text);
      if (!text.includes("is busy")) return new Response("");
      while (!busyMayFail) await new Promise((done) => setTimeout(done, 5));
      return new Response("", { status: 500 });
    });
    await site(1, 200);
    at(MINUTE_MS);
    const alarm = runDurableObjectAlarm(counter);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    await counter.report({ kind: "refused" });
    await vi.waitFor(() => expect(posted).toHaveLength(2));
    busyMayFail = true;
    await alarm;
    await minutes(1, 12);
    expect(posted).toHaveLength(3);
    expect(posted[1]).toContain("is refusing work");
    expect(posted[2]).toContain("no longer refusing work");
  });

  it("gives up on an end notice an hour after it was first due", async () => {
    await withSlack();
    await counter.report({ kind: "refused" });
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    await withEnv({ SLACK_WEBHOOK_URL: undefined });
    // Due at minute 10, and still followed up to an hour later.
    await minutes(0, 69);
    expect(await alarmAt()).toBe(start + 70 * MINUTE_MS);
    await minutes(69, 70);
    expect(await alarmAt()).toBe(start + 2 * HOUR_MS);
    await withSlack();
    at(2 * HOUR_MS);
    await runDurableObjectAlarm(counter);
    expect(posted).toHaveLength(1);
  });

  it("gives each refusal's end an hour of its own", async () => {
    await withSlack();
    await counter.report({ kind: "refused" });
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    await withEnv({ SLACK_WEBHOOK_URL: undefined });
    await minutes(0, 65);
    await counter.report({ kind: "refused" });
    await minutes(65, 76);
    await withSlack();
    await minutes(76, 136);
    expect(posted.filter((text) => text.includes("no longer refusing"))).toHaveLength(1);
  });

  it.each(["tellTeam", "sampleEditing", "dropSamples", "setNextAlarm"])(
    "writes the hour and sets the next alarm when %s throws",
    async (step) => {
      await site(1, 5);
      await runInDurableObject(counter, (instance) => {
        (instance as unknown as Record<string, unknown>)[step] = () => {
          throw new Error(`${step} failed`);
        };
      });
      at(HOUR_MS);
      await runDurableObjectAlarm(counter);
      expect(await rowsFrom(0, HOUR_MS)).toMatchObject([{ most_editing: 5 }]);
      expect(await alarmAt()).toBeGreaterThan(start + HOUR_MS);
    },
  );

  it("answers a report while Slack has not answered", async () => {
    await withSlack();
    let answered = false;
    vi.stubGlobal("fetch", async () => {
      await new Promise((done) => setTimeout(done, 300));
      answered = true;
      return new Response("");
    });
    await counter.report({ kind: "refused" });
    expect(answered).toBe(false);
    expect((await counter.read()).refused24h).toBe(1);
    await vi.waitFor(() => expect(answered).toBe(true));
  });
});
