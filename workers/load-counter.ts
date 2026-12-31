/**
 * The load counter: a Durable Object, one for the whole service, that counts
 * people editing, refused work, failed publishes and the time saves take.
 *
 * The counts are in the object's own storage because the moment they matter
 * most is the one when the main database refuses work. Only the hourly totals
 * go there, one row an hour, for keeping. An hour the database refuses stays
 * here and is written by a later alarm.
 *
 * `report` is called while an author waits for something else, so it does only
 * local writes. The notices and the main database belong to the alarm, which
 * runs every minute while there is something to follow, every hour while there
 * are samples to write or drop, and otherwise not at all. The first refusal is
 * the exception: its notice starts at once, and the report does not wait for it.
 *
 * Reports carry a site's id and numbers, never a name or content.
 *
 * Storage: `sites` has each site's latest count; `minutes` and `saves` have the
 * samples, by whole minutes since the epoch; `kept` has single values.
 *
 * @version v1.6.0-beta
 */

import { DurableObject } from "cloudflare:workers";
import { postNotice } from "../app/lib/slack.server";
import {
  HOUR_MS,
  MINUTE_MS,
  REFUSING_FOR_MS,
  SILENT_AFTER_MS,
  medianOf,
  messageFor,
  nextState,
  noticeText,
  roundSaveMs,
  toldAfter,
  type LastSent,
  type LoadFigures,
  type LoadPoint,
  type LoadReport,
  type LoadState,
  type LoadView,
} from "./load-state";

const HOUR = 60;
const DAY = 24 * HOUR;
/** Samples are dropped after this many minutes. */
const KEEP = 2 * DAY;
/** Minutes in one point of the series. */
const POINT = 10;

const minuteOf = (ms: number): number => Math.floor(ms / MINUTE_MS);

interface Kept {
  last_refused_at: number;
  told: LoadState;
  last_sent: LastSent;
  /** When the end of the present refusal was first due, if Slack has not taken it. */
  end_due_at: number;
  /** The last hour written to the main database, in hours since the epoch. */
  written_hour: number;
}

export class LoadCounter extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS sites (
        site_id INTEGER PRIMARY KEY,
        people INTEGER NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS minutes (
        minute INTEGER PRIMARY KEY,
        editing INTEGER NOT NULL DEFAULT 0,
        refused INTEGER NOT NULL DEFAULT 0,
        failed_publishes INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS saves (
        minute INTEGER NOT NULL,
        ms INTEGER NOT NULL,
        n INTEGER NOT NULL,
        PRIMARY KEY (minute, ms)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS kept (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  async report(report: LoadReport): Promise<void> {
    const now = Date.now();
    if (report.kind === "site") {
      this.countSite(report, now);
    } else if (report.kind === "publish_failed") {
      this.sql.exec(
        `INSERT INTO minutes (minute, failed_publishes) VALUES (?, 1)
         ON CONFLICT (minute) DO UPDATE SET failed_publishes = failed_publishes + 1`,
        minuteOf(now),
      );
    } else {
      this.sql.exec(
        `INSERT INTO minutes (minute, refused) VALUES (?, 1)
         ON CONFLICT (minute) DO UPDATE SET refused = refused + 1`,
        minuteOf(now),
      );
      const before = this.kept("last_refused_at");
      this.keep("last_refused_at", now);
      // Refusals come many at a time; only the one that begins them can change
      // the state.
      if (before === undefined || now - before >= REFUSING_FOR_MS) {
        this.ctx.waitUntil(this.attempt("notice not sent", () => this.tellTeam(now)));
      }
    }

    const due = (minuteOf(now) + 1) * MINUTE_MS;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > due) await this.ctx.storage.setAlarm(due);
  }

  async read(): Promise<LoadView> {
    const now = Date.now();
    const minute = minuteOf(now);
    const figures = this.figures(now);
    const counts = this.sql
      .exec<{ refused: number; failed: number }>(
        `SELECT COALESCE(SUM(refused), 0) AS refused, COALESCE(SUM(failed_publishes), 0) AS failed
         FROM minutes WHERE minute > ?`,
        minute - DAY,
      )
      .one();
    const today = this.sql
      .exec<{ most: number }>(
        "SELECT COALESCE(MAX(editing), 0) AS most FROM minutes WHERE minute >= ?",
        minute - (minute % DAY),
      )
      .one();
    return {
      state: nextState(figures, now),
      editing: figures.editing,
      refused24h: counts.refused,
      failedPublishes24h: counts.failed,
      saveMs: figures.saveMs,
      highestToday: Math.max(today.most, figures.editing),
      series: this.series(minute, figures.editing),
    };
  }

  /**
   * Each step is attempted by itself, so that one failure neither stops the
   * rest nor leaves the object without an alarm: the runtime repeats an alarm
   * that throws only a few times.
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    await this.attempt("editing not sampled", () => {
      this.sql.exec("DELETE FROM sites WHERE at <= ?", now - SILENT_AFTER_MS);
      this.sampleEditing(now);
    });
    await this.attempt("notice not sent", () => this.tellTeam(now));
    const written = await this.attempt("hour not written, kept for the next alarm", () =>
      this.writeHours(now),
    );
    await this.attempt("samples not dropped", () => this.dropSamples(now));
    const set = await this.attempt("next alarm not worked out", () => this.setNextAlarm(written));
    if (!set) await this.ctx.storage.setAlarm((minuteOf(Date.now()) + 1) * MINUTE_MS);
  }

  /** Runs `step`, logs a failure, and answers whether it succeeded. */
  private async attempt(failure: string, step: () => void | Promise<void>): Promise<boolean> {
    try {
      await step();
      return true;
    } catch (err) {
      console.error(`[load] ${failure}:`, err);
      return false;
    }
  }

  private countSite(report: Extract<LoadReport, { kind: "site" }>, now: number): void {
    if (report.people > 0) {
      this.sql.exec(
        `INSERT INTO sites (site_id, people, at) VALUES (?, ?, ?)
         ON CONFLICT (site_id) DO UPDATE SET people = excluded.people, at = excluded.at`,
        report.siteId,
        report.people,
        now,
      );
    } else {
      this.sql.exec("DELETE FROM sites WHERE site_id = ?", report.siteId);
    }
    for (const ms of report.savesMs ?? []) {
      this.sql.exec(
        `INSERT INTO saves (minute, ms, n) VALUES (?, ?, 1)
         ON CONFLICT (minute, ms) DO UPDATE SET n = n + 1`,
        minuteOf(now),
        roundSaveMs(ms),
      );
    }
    // Here as well as in the alarm, so that someone who comes and goes within
    // a minute is in its highest count.
    this.sampleEditing(now);
  }

  /** Raises this minute's highest count. A minute with nobody editing has no row. */
  private sampleEditing(now: number): void {
    const editing = this.editing(now);
    if (editing === 0) return;
    this.sql.exec(
      `INSERT INTO minutes (minute, editing) VALUES (?, ?)
       ON CONFLICT (minute) DO UPDATE SET editing = MAX(editing, excluded.editing)`,
      minuteOf(now),
      editing,
    );
  }

  private editing(now: number): number {
    return this.sql
      .exec<{ people: number }>(
        "SELECT COALESCE(SUM(people), 0) AS people FROM sites WHERE at > ?",
        now - SILENT_AFTER_MS,
      )
      .one().people;
  }

  private figures(now: number): LoadFigures {
    const saves = this.savesBetween(minuteOf(now) - HOUR + 1, minuteOf(now) + 1);
    return {
      editing: this.editing(now),
      lastRefusedAt: this.kept("last_refused_at") ?? null,
      saveMs: medianOf(saves),
      saves: saves.reduce((sum, group) => sum + group.n, 0),
    };
  }

  private savesBetween(from: number, before: number): Array<{ ms: number; n: number }> {
    return this.sql
      .exec<{ ms: number; n: number }>(
        "SELECT ms, SUM(n) AS n FROM saves WHERE minute >= ? AND minute < ? GROUP BY ms",
        from,
        before,
      )
      .toArray();
  }

  private series(minute: number, editing: number): LoadPoint[] {
    const last = Math.floor(minute / POINT);
    const first = last - DAY / POINT + 1;
    const highest = new Map(
      this.sql
        .exec<{ point: number; editing: number }>(
          "SELECT minute / ? AS point, MAX(editing) AS editing FROM minutes WHERE minute >= ? GROUP BY point",
          POINT,
          first * POINT,
        )
        .toArray()
        .map((row) => [row.point, row.editing]),
    );
    highest.set(last, Math.max(highest.get(last) ?? 0, editing));
    return Array.from({ length: DAY / POINT }, (_, i) => ({
      at: (first + i) * POINT * MINUTE_MS,
      editing: highest.get(first + i) ?? 0,
    }));
  }

  /**
   * Sends the notice that is due, if one is. The message is stored as sent
   * before Slack is asked, so that a refusal arriving meanwhile does not send
   * it again. When Slack does not take it, the team was not told, but the hour
   * still has to pass: a request that ended without an answer may have arrived.
   *
   * An end that Slack has not taken an hour after it was first due is given up,
   * and counts as told. Otherwise a webhook that is gone would keep the alarm
   * running every minute for good.
   */
  private async tellTeam(now: number): Promise<void> {
    const figures = this.figures(now);
    const state = nextState(figures, now);
    const told = this.kept("told") ?? "normal";
    const lastSent = this.kept("last_sent") ?? {};
    const message = messageFor(told, state, lastSent, now);
    const toldNow = toldAfter(told, state, message);
    if (toldNow !== told) this.keep("told", toldNow);
    if (state === "refusing") this.forget("end_due_at");
    if (!message) return;
    this.keep("last_sent", { ...lastSent, [message]: now });
    const text = noticeText(message, state, figures, this.env.COMPOSITOR_URL);
    if (await postNotice(this.env, text)) return;
    // Another notice may have been sent while Slack was asked for this one.
    if (this.kept("told") !== toldNow) return;
    if (message === "refusing_ended") {
      const dueAt = this.kept("end_due_at") ?? now;
      if (now - dueAt >= HOUR_MS) return;
      this.keep("end_due_at", dueAt);
    }
    this.keep("told", told);
  }

  /**
   * Writes every hour that is over and not yet written, and throws when the
   * database refuses one. An hour in which nothing happened has no row. The hour is
   * the key and its figures no longer change, so writing it again after an
   * alarm that stopped halfway gives the same row.
   */
  private async writeHours(now: number): Promise<void> {
    const current = Math.floor(minuteOf(now) / HOUR);
    const hours = this.sql
      .exec<{ hour: number; most: number; refused: number; failed: number }>(
        `SELECT minute / ${HOUR} AS hour, MAX(editing) AS most, SUM(refused) AS refused,
                SUM(failed_publishes) AS failed
         FROM (SELECT minute, editing, refused, failed_publishes FROM minutes
               UNION ALL SELECT minute, 0, 0, 0 FROM saves)
         WHERE minute >= ? AND minute < ? GROUP BY hour ORDER BY hour`,
        ((this.kept("written_hour") ?? -1) + 1) * HOUR,
        current * HOUR,
      )
      .toArray();
    for (const row of hours) {
      await this.env.DB.prepare(
        `INSERT INTO stat_load_hours (hour, most_editing, refused, failed_publishes, save_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (hour) DO UPDATE SET most_editing = excluded.most_editing,
           refused = excluded.refused, failed_publishes = excluded.failed_publishes,
           save_ms = excluded.save_ms`,
      )
        .bind(
          new Date(row.hour * HOUR_MS).toISOString().slice(0, 13),
          row.most,
          row.refused,
          row.failed,
          medianOf(this.savesBetween(row.hour * HOUR, (row.hour + 1) * HOUR)),
        )
        .run();
      this.keep("written_hour", row.hour);
    }
  }

  /** Drops samples past 48 hours, except those of an hour not yet written. */
  private dropSamples(now: number): void {
    const before = Math.min(
      minuteOf(now) - KEEP + 1,
      ((this.kept("written_hour") ?? -1) + 1) * HOUR,
    );
    this.sql.exec("DELETE FROM minutes WHERE minute < ?", before);
    this.sql.exec("DELETE FROM saves WHERE minute < ?", before);
  }

  private async setNextAlarm(written: boolean): Promise<void> {
    const now = Date.now();
    const following =
      !written ||
      this.editing(now) > 0 ||
      nextState(this.figures(now), now) !== "normal" ||
      (this.kept("told") ?? "normal") !== "normal";
    if (following) {
      await this.ctx.storage.setAlarm((minuteOf(now) + 1) * MINUTE_MS);
      return;
    }
    const samples = this.sql
      .exec<{ any: number }>(
        "SELECT EXISTS (SELECT 1 FROM minutes) OR EXISTS (SELECT 1 FROM saves) AS any",
      )
      .one().any;
    if (samples) {
      await this.ctx.storage.setAlarm((Math.floor(now / HOUR_MS) + 1) * HOUR_MS);
    }
  }

  private kept<K extends keyof Kept>(key: K): Kept[K] | undefined {
    const [row] = this.sql
      .exec<{ value: string }>("SELECT value FROM kept WHERE key = ?", key)
      .toArray();
    return row && (JSON.parse(row.value) as Kept[K]);
  }

  private keep<K extends keyof Kept>(key: K, value: Kept[K]): void {
    this.sql.exec(
      "INSERT INTO kept (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify(value),
    );
  }

  private forget(key: keyof Kept): void {
    this.sql.exec("DELETE FROM kept WHERE key = ?", key);
  }
}
