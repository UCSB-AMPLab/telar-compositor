/**
 * The rules of the load counter, with no storage and no clock of their own:
 * which state the figures give, which notice the team gets, and what it says.
 *
 * A notice follows from the state the team was last told of, not from the state
 * a minute ago. A notice held back by the limit of one an hour is therefore
 * sent when the hour is over if it is still true, and the end of a refusal is
 * announced only when its beginning was.
 *
 * @version v1.6.0-beta
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;

/** The counter is one object for the whole service; this is its name. */
export const LOAD_COUNTER_NAME = "service";

// What the load test showed, and the limit set from it.
/** From this many people editing at once, the Compositor is busy. */
export const BUSY_AT = 200;
/** This many people editing at once passed every round of the test. */
export const TESTED = 300;
/** The database began to refuse work between these numbers of people. */
export const REFUSALS_BEGAN: readonly [number, number] = [350, 450];
/** The UTC day of the test. */
export const TESTED_ON = "2026-12-30";
/**
 * A median save slower than this is busy: twice the median in the test with
 * `TESTED` people. With null, save times never make the state busy.
 */
export const SLOW_SAVE_MS: number | null = 420;

/** Fewer saves than this in an hour say nothing about the service as a whole. */
export const SAVES_FOR_SLOW = 20;
/** A refusal counts toward the state for this long. */
export const REFUSING_FOR_MS = 10 * MINUTE_MS;
/** A site that has not reported for this long is not counted. */
export const SILENT_AFTER_MS = 10 * MINUTE_MS;

export type LoadReport =
  | { kind: "site"; siteId: number; people: number; savesMs?: number[] }
  | { kind: "refused" }
  | { kind: "publish_failed" };

export type LoadState = "normal" | "busy" | "refusing";

/** The highest count in the ten minutes that start at `at`, in epoch milliseconds. */
export interface LoadPoint {
  at: number;
  editing: number;
}

export interface LoadView {
  state: LoadState;
  editing: number;
  refused24h: number;
  failedPublishes24h: number;
  /** Median of the last hour; null when nothing was saved in it. */
  saveMs: number | null;
  /** The highest count since midnight UTC. */
  highestToday: number;
  /** The last 24 hours, oldest first, with a point for every ten minutes. */
  series: LoadPoint[];
}

/** What the state is read from. */
export interface LoadFigures {
  editing: number;
  lastRefusedAt: number | null;
  /** The median save of the last hour, and how many saves it is taken from. */
  saveMs: number | null;
  saves: number;
}

function savesAreSlow(view: LoadFigures, slowSaveMs: number | null): boolean {
  return (
    slowSaveMs !== null &&
    view.saveMs !== null &&
    view.saves >= SAVES_FOR_SLOW &&
    view.saveMs > slowSaveMs
  );
}

export function nextState(
  view: LoadFigures,
  now: number,
  slowSaveMs: number | null = SLOW_SAVE_MS,
): LoadState {
  if (view.lastRefusedAt !== null && now - view.lastRefusedAt < REFUSING_FOR_MS) return "refusing";
  if (view.editing >= BUSY_AT || savesAreSlow(view, slowSaveMs)) return "busy";
  return "normal";
}

export type LoadMessage = "busy" | "refusing" | "refusing_ended";
/** When each message was last sent. */
export type LastSent = Partial<Record<LoadMessage, number>>;

/** The message due when the team was last told `prev` and the state is `next`. */
export function messageFor(
  prev: LoadState,
  next: LoadState,
  lastSent: LastSent,
  now: number,
): LoadMessage | null {
  if (prev === next) return null;
  let message: LoadMessage;
  if (next === "refusing") message = "refusing";
  else if (prev === "refusing") message = "refusing_ended";
  else if (next === "busy") message = "busy";
  else return null;
  const last = lastSent[message];
  return last !== undefined && now - last < HOUR_MS ? null : message;
}

/**
 * The state the team counts as told of, after `message` was sent or none was.
 * The end of a busy spell gives no message, so it needs none to count as told.
 */
export function toldAfter(
  prev: LoadState,
  next: LoadState,
  message: LoadMessage | null,
): LoadState {
  if (message) return next;
  return prev === "busy" && next === "normal" ? "normal" : prev;
}

/** The notice's text, in Slack's markup. `url` is the Compositor's own address. */
export function noticeText(
  message: LoadMessage,
  state: LoadState,
  view: LoadFigures,
  url: string | undefined,
): string {
  const people =
    view.editing === 1 ? "1 person is editing." : `${view.editing} people are editing at once.`;
  const lines: string[] = [];
  if (message === "busy") {
    lines.push(`The Compositor is busy. ${people}`);
    lines.push(
      view.editing >= BUSY_AT || view.saveMs === null
        ? `In tests, it worked for ${TESTED} people at once.`
        : `Saving is slow: the median time to save in the last hour was ${view.saveMs} ms.`,
    );
  } else if (message === "refusing") {
    lines.push(`The Compositor's database is refusing work. ${people}`);
    lines.push(
      `In tests, refusals began between ${REFUSALS_BEGAN[0]} and ${REFUSALS_BEGAN[1]} people at once.`,
    );
  } else {
    lines.push(`The Compositor's database is no longer refusing work. ${people}`);
    if (state === "busy") lines.push("The Compositor is still busy.");
  }
  if (url) lines.push(`<${url.replace(/\/+$/, "")}/r/load|Open System load>`);
  return lines.join("\n");
}

/** A save time to two significant digits, so that a minute's saves group into a few rows. */
export function roundSaveMs(ms: number): number {
  const whole = Math.max(0, Math.round(ms));
  const step = 10 ** Math.max(0, String(whole).length - 2);
  return Math.round(whole / step) * step;
}

/** The median of values given as how often each occurs, in any order. */
export function medianOf(groups: ReadonlyArray<{ ms: number; n: number }>): number | null {
  const sorted = [...groups].sort((a, b) => a.ms - b.ms);
  const total = sorted.reduce((sum, group) => sum + group.n, 0);
  if (total === 0) return null;
  const valueAt = (index: number): number => {
    let passed = 0;
    for (const group of sorted) {
      passed += group.n;
      if (index < passed) return group.ms;
    }
    return sorted[sorted.length - 1].ms;
  };
  return Math.round((valueAt(Math.floor((total - 1) / 2)) + valueAt(Math.floor(total / 2))) / 2);
}
