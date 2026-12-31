/**
 * What one collaboration object tells the load counter: how many people have
 * its site open, how long its saves take, and what the main database refused.
 *
 * People are counted by account id here, and only the number is sent. A site
 * is reported when someone joins, leaves, or changes something, at most once a
 * minute. A count that changed within the minute goes out with the alarm the
 * object has for its saves whenever a socket is open, so nothing here sets an
 * alarm or a timer. The counter forgets a site ten minutes after its last
 * report; where nobody has joined or changed anything for that long, a person
 * leaving is not reported, since the report would count the rest again.
 *
 * A count the counter did not take is sent again by the next alarm, and by no
 * edit before it. A refusal it did not take is lost.
 *
 * A deployment closes every socket. The first person back is reported at once
 * and the rest up to 90 seconds later, so the count is low for that long.
 *
 * A refusal counts when nothing repeats the work, or when the repetition is
 * refused as well. Work that is repeated counts at most once a minute, all of
 * it together: an edit's records and the save behind it meet one overload.
 *
 * The object can leave memory between two messages, so what it has to remember
 * is kept in the attachment of one open socket. If that socket closes first,
 * the site may be reported once more within the minute.
 *
 * No method throws: each runs beside an edit, a save, or a join.
 *
 * @version v1.6.0-beta
 */

import { isD1Overload } from "~/lib/d1-overload";
import { CounterLink, SiteReporter } from "~/lib/load-report";
import { MINUTE_MS, SILENT_AFTER_MS, type LoadReport } from "./load-state";

/** A report carries the times of this many saves at most, the latest. */
const SAVES_KEPT = 20;

/** Work that is repeated when it fails: a save, and the records of an edit. */
type Repeated = "save" | "records";

/** What a socket's attachment keeps. */
export interface SiteLoadMemory {
  /** Grows with each writing; the largest on any socket is the latest. */
  rev: number;
  at: number | null;
  people: number | null;
  activeAt: number | null;
  owed: Repeated[];
  countedAt: number | null;
}

/**
 * What follows a save that fails: the alarm repeats it, nothing does (the last
 * person has left), somebody asked for it and is told, or the caller tries
 * again and itself reports a failure of the last try.
 */
export type SaveKind = "retried" | "last" | "asked" | "tried";

interface Deps {
  env: () => Env;
  siteId: () => number | null;
  waitUntil: (promise: Promise<unknown>) => void;
  sockets: () => WebSocket[];
}

type Attachment = { userId?: unknown; removed?: unknown; load?: SiteLoadMemory };

function attachmentOf(ws: WebSocket): Attachment | null {
  const held: unknown = ws.deserializeAttachment();
  return typeof held === "object" && held !== null ? held : null;
}

export class SiteLoad {
  private reporter = new SiteReporter();
  private rev = 0;
  /** Site reports sent by this instance. */
  private offers = 0;
  /** When someone last joined or changed something. */
  private activeAt: number | null = null;
  /** Work refused once and not yet repeated. */
  private owed = new Set<Repeated>();
  /** When a refusal of repeated work was last counted. */
  private countedAt: number | null = null;
  /** The times of the saves since the last report, oldest first. */
  private savesMs: number[] = [];
  /** The refusal of a row the save now running went on without. */
  private refusedRow: unknown = undefined;
  private counted = new WeakSet<object>();
  private restored = false;
  private counter = new CounterLink(() => this.deps.env());

  constructor(private deps: Deps) {}

  /** Someone has joined; their socket is open. */
  joined(): void {
    this.changed();
  }

  /** Someone has changed something. */
  changed(): void {
    this.quietly(() => {
      const now = Date.now();
      this.restore();
      this.activeAt = now;
      // Whoever made the change is there, so the count is above 0, and within
      // the minute it is not worth counting.
      if (this.reporter.ready(now)) this.offer(now);
    });
  }

  /** The socket `closing` is closing. */
  left(closing: WebSocket): void {
    this.quietly(() => {
      this.restore(closing);
      this.offer(Date.now(), closing);
    });
  }

  /** The object's alarm has run: send what an earlier moment held back. */
  tick(): void {
    this.quietly(() => {
      this.restore();
      if (this.savesMs.length === 0 && this.people() === this.reporter.people) return;
      // The last count was not taken: the minute after it does not have to pass.
      if (this.reporter.people === null) this.reporter.at = null;
      this.offer(Date.now());
    });
  }

  /**
   * A save has ended. `ms` is how long it took, or null when it wrote nothing;
   * `err` is what stopped it.
   */
  saveEnded(kind: SaveKind, ms: number | null, err?: unknown): void {
    this.quietly(() => {
      const refusal = err ?? this.refusedRow;
      this.refusedRow = undefined;
      if (refusal === undefined) {
        if (ms !== null) this.savesMs = [...this.savesMs, ms].slice(-SAVES_KEPT);
        this.landed("save");
      } else if (kind === "asked" || (kind === "tried" && err === undefined)) {
        this.refused(refusal);
      } else if (kind === "tried") {
        return;
      } else {
        this.refusedForNow("save", refusal, kind === "last");
      }
    });
  }

  /** The save now running went on without a row, because of `err`. */
  rowRefused(err: unknown): void {
    if (isD1Overload(err)) this.refusedRow = err;
  }

  /** The records of an edit were written, or refused with `err`. */
  recordsEnded(err?: unknown): void {
    this.quietly(() => {
      if (err === undefined) this.landed("records");
      else this.refusedForNow("records", err, false);
    });
  }

  /** Something somebody waits for ended in `err`. One error counts once. */
  refused(err: unknown): void {
    this.quietly(() => {
      if (!isD1Overload(err)) return;
      if (typeof err === "object" && err !== null) {
        if (this.counted.has(err)) return;
        this.counted.add(err);
      }
      this.send({ kind: "refused" });
    });
  }

  private refusedForNow(work: Repeated, err: unknown, final: boolean): void {
    if (!isD1Overload(err)) return;
    this.restore();
    const now = Date.now();
    const counts =
      (final || this.owed.has(work)) && (this.countedAt === null || now - this.countedAt >= MINUTE_MS);
    if (!counts && this.owed.has(work)) return;
    this.owed.add(work);
    if (counts) {
      this.countedAt = now;
      this.refused(err);
    }
    this.remember();
  }

  private landed(work: Repeated): void {
    this.restore();
    if (this.owed.delete(work)) this.remember();
  }

  private offer(now: number, closing?: WebSocket): void {
    const siteId = this.deps.siteId();
    if (siteId === null) return;
    const people = this.people(closing);
    const quiet = this.activeAt === null || now - this.activeAt >= SILENT_AFTER_MS;
    if (people > 0 && quiet) return;
    if (!this.reporter.due(now, people)) return;
    const savesMs = this.savesMs;
    this.savesMs = [];
    this.remember(closing);
    const nth = ++this.offers;
    this.send({ kind: "site", siteId, people, ...(savesMs.length === 0 ? {} : { savesMs }) }, () =>
      this.quietly(() => {
        this.savesMs = [...savesMs, ...this.savesMs].slice(-SAVES_KEPT);
        // A later count has gone out since, and stands for this one.
        if (nth !== this.offers) return;
        this.reporter.people = null;
        this.remember(closing);
      }),
    );
  }

  private send(report: LoadReport, lost?: () => void): void {
    this.counter.send(this.deps.waitUntil, report, lost);
  }

  /** The people with an open socket, `closing` left out. */
  private people(closing?: WebSocket): number {
    const ids = new Set<unknown>();
    for (const ws of this.openSockets(closing)) {
      const held = attachmentOf(ws);
      if (held && held.removed !== true) ids.add(held.userId);
    }
    return ids.size;
  }

  private openSockets(closing?: WebSocket): WebSocket[] {
    return this.deps.sockets().filter((ws) => ws !== closing && ws.readyState === WebSocket.OPEN);
  }

  /** Read back, once, what an earlier instance kept. */
  private restore(closing?: WebSocket): void {
    if (this.restored) return;
    this.restored = true;
    const sockets = this.deps.sockets();
    if (closing && !sockets.includes(closing)) sockets.push(closing);
    let latest: SiteLoadMemory | undefined;
    for (const ws of sockets) {
      const kept = attachmentOf(ws)?.load;
      if (kept && (!latest || kept.rev > latest.rev)) latest = kept;
    }
    if (!latest) return;
    this.rev = latest.rev;
    this.reporter = new SiteReporter(latest.at, latest.people);
    this.activeAt = latest.activeAt;
    this.owed = new Set(latest.owed);
    this.countedAt = latest.countedAt;
  }

  private remember(closing?: WebSocket): void {
    const [ws] = this.openSockets(closing);
    const held = ws && attachmentOf(ws);
    if (!held) return;
    this.rev += 1;
    const load: SiteLoadMemory = {
      rev: this.rev,
      at: this.reporter.at,
      people: this.reporter.people,
      activeAt: this.activeAt,
      owed: [...this.owed],
      countedAt: this.countedAt,
    };
    ws.serializeAttachment({ ...held, load });
  }

  private quietly(step: () => void): void {
    try {
      step();
    } catch (err) {
      console.warn("[load] site not reported:", err instanceof Error ? err.name : "unknown");
    }
  }
}
