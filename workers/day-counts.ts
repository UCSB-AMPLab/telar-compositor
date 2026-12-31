/**
 * The collaboration object's own memory of what it has counted for each day.
 *
 * It is separate from the memory that feeds `activity_log`, which holds one
 * entry for each person and item for as long as the object stays open. Counts
 * belong to a day, so an item already counted yesterday counts again today.
 *
 * A touch is kept with the UTC day it was made on, from the edit until the
 * database has taken it. A write that is still out at midnight, or that fails
 * and goes again the next morning, therefore still counts for the day of the
 * edit. Nothing here throws into the edit or the save it runs beside.
 *
 * Every feed entry is stored as counted, its count sent or not. A count that is
 * refused and then lost with the object, before a later edit or save can send
 * it, is therefore gone: the copy of uncounted entries does not see it.
 *
 * A batch the database committed but whose answer was lost looks like one that
 * failed, and is sent again: its items are then counted twice.
 *
 * @version v1.6.0-beta
 */

import type * as Y from "yjs";
import { entityMaps } from "~/lib/value-domains";
import { statDay } from "~/lib/stat-refs";
import { statDayBinds, statDaySql } from "~/lib/stat-writes";
import {
  buildActivityRows, ENTITY_RESOLUTION, renderedValue, type SnapshotActivityRow,
} from "./collaboration-helpers";

/** What one person is about to be credited with for one day. */
export interface DayTake {
  day: string;
  actorUserId: number;
  edited: number;
  added: number;
  /** What `undo` gives back: the items counted, and those counted as added. */
  items: string[];
  addedItems: string[];
}

/** How long an edit leaves the counts alone after the database refused them. */
export const RETRY_AFTER_MS = 30_000;

interface Touch { day: string; userId: number; path: string }

/** The statements for everything waiting, and what to call if they fail. */
export interface PendingCounts { statements: D1PreparedStatement[]; undo: () => void }

/** What an edit carries when it brings no counts. */
export const NO_COUNTS: PendingCounts = { statements: [], undo: () => {} };

export class DayCounts {
  /** Touched and not yet taken by the database, in the order it happened. */
  private pending = new Map<string, Touch>();
  /** For each day, `person:item` for everything counted. */
  private counted = new Map<string, Set<string>>();
  /** Items counted as added, by anyone, on any day. */
  private added = new Set<string>();
  private abandonments = 0;
  private failedAt: number | null = null;
  private sending = false;

  /** Keep one field path a person has just changed. */
  touch(userId: number, path: string): void {
    const day = statDay(new Date().toISOString());
    const [collection, id] = path.split(":");
    this.pending.set(`${day}:${userId}:${collection}:${id}`, { day, userId, path });
  }

  /**
   * Take what has not been counted yet for this day. An item counts once a day
   * for each person, and as added only once: for the first person who changed
   * it, on the first day.
   */
  take(day: string, touched: SnapshotActivityRow[]): DayTake[] {
    const counted = this.countedOn(day);
    const takes = new Map<number, DayTake>();
    for (const row of touched) {
      const item = `${row.entityType}:${row.entityId}`;
      const key = `${row.actorUserId}:${item}`;
      if (counted.has(key)) continue;
      counted.add(key);
      let taken = takes.get(row.actorUserId);
      if (!taken) {
        taken = { day, actorUserId: row.actorUserId, edited: 0, added: 0, items: [], addedItems: [] };
        takes.set(row.actorUserId, taken);
      }
      taken.items.push(key);
      if (row.verb === "added" && !this.added.has(item)) {
        this.added.add(item);
        taken.addedItems.push(item);
        taken.added += 1;
      } else {
        taken.edited += 1;
      }
    }
    return [...takes.values()];
  }

  /** Give back what a failed write took, so that it can be counted again. */
  undo(taken: DayTake[]): void {
    for (const { day, items, addedItems } of taken) {
      for (const key of items) this.counted.get(day)?.delete(key);
      for (const item of addedItems) this.added.delete(item);
    }
  }

  /** Whether anything is waiting to be sent. */
  get waiting(): boolean {
    return this.pending.size > 0;
  }

  /**
   * What an edit adds to its own batch. Nothing for a while after a failure, so
   * that a database refusing the counts is not asked again at every keystroke
   * and the feed's entries still go through.
   */
  forEdit(db: D1Database, ydoc: Y.Doc, projectId: number): PendingCounts {
    if (this.failedAt !== null && Date.now() - this.failedAt < RETRY_AFTER_MS) return NO_COUNTS;
    return this.statements(db, ydoc, projectId);
  }

  /**
   * Take everything waiting, as statements. It is taken before the caller
   * awaits anything, so two messages handled at once never send one item twice.
   * What was taken is given back if a statement cannot be built.
   */
  statements(db: D1Database, ydoc: Y.Doc, projectId: number): PendingCounts {
    const waiting = this.pending;
    const abandonments = this.abandonments;
    const taken: DayTake[] = [];
    this.pending = new Map();
    const undo = (): void => {
      this.failedAt = Date.now();
      this.undo(taken);
      if (this.abandonments !== abandonments) return;
      // Ahead of what has been touched since, so the first person in a new
      // item is still the one it counts as added for.
      this.pending = new Map([...waiting, ...this.pending]);
    };
    try {
      const byDay = new Map<string, SnapshotActivityRow[]>();
      const identityOf = identities(ydoc);
      for (const { day, userId, path } of waiting.values()) {
        let rows = byDay.get(day);
        if (!rows) byDay.set(day, rows = []);
        for (const row of buildActivityRows([userId], new Map([[userId, new Set([path])]]), projectId)) {
          rows.push({ ...row, entityId: identityOf(row) });
        }
      }
      for (const [day, rows] of byDay) taken.push(...this.take(day, rows));
      const statements = taken.map((t) =>
        db.prepare(statDaySql()).bind(...statDayBinds(t.day, t.actorUserId, projectId, t)));
      return { statements, undo: statements.length > 0 ? undo : NO_COUNTS.undo };
    } catch (err) {
      undo();
      throw err;
    }
  }

  /**
   * Send what is waiting in batches of its own, one at a time. A save starts
   * this once its rows are in the database and does not wait for it; what a
   * save leaves here while a batch is out goes in the next. A failure is logged
   * and waits for a later edit or save. `ended` is told of each batch: nothing
   * when the database took it, and otherwise the error.
   */
  async send(db: D1Database, ydoc: Y.Doc, projectId: number, ended?: (err?: unknown) => void): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    let counts = NO_COUNTS;
    try {
      while (this.waiting) {
        counts = NO_COUNTS;
        counts = this.statements(db, ydoc, projectId);
        if (counts.statements.length > 0) {
          await db.batch(counts.statements);
          ended?.();
        }
        this.failedAt = null;
      }
    } catch (err) {
      counts.undo();
      ended?.(err);
      console.error("[statistics] counts not written; will retry on a later edit or save", err);
    } finally {
      this.sending = false;
    }
  }

  /** Drop what is waiting, with the rest of an abandoned document's credit. */
  abandon(): void {
    this.pending.clear();
    this.abandonments += 1;
  }

  /**
   * What has been counted for a day. The two latest days are kept: a write can
   * be out across midnight, and an older day gains no new touches.
   */
  private countedOn(day: string): Set<string> {
    let counted = this.counted.get(day);
    if (!counted) {
      counted = new Set();
      this.counted.set(day, counted);
      for (const old of [...this.counted.keys()].sort().slice(0, -2)) this.counted.delete(old);
    }
    return counted;
  }
}

/**
 * What identifies an item for as long as the document is open. A new item's
 * field paths carry its `_temp_id` until a save gives it a row and its row id
 * from then on, and an author can change its address at any time; the
 * `_temp_id` stays on it throughout, and an item that came from a row keeps its
 * row id. Every setting is one item, the settings.
 *
 * Each collection is read once, however many items are looked up in it: one
 * transaction can change hundreds.
 */
function identities(ydoc: Y.Doc): (row: SnapshotActivityRow) => string {
  const read = new Map<string, Map<string, string>>();
  return ({ entityType, entityId }) => {
    const place = ENTITY_RESOLUTION[entityType];
    if (!place) return "";
    let known = read.get(place.collection);
    if (!known) {
      known = new Map();
      read.set(place.collection, known);
      for (const m of entityMaps(ydoc.getArray<unknown>(place.collection)).maps) {
        const rowId = renderedValue(m.get("_id"));
        const tempId = renderedValue(m.get("_temp_id"));
        // The first item to hold an id keeps it, as a search in order finds it.
        for (const id of [rowId, tempId]) if (id && !known.has(id)) known.set(id, tempId || rowId);
      }
    }
    return known.get(entityId) ?? entityId;
  };
}
