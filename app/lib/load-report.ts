/**
 * Reports to the load counter, and the reading administrators see.
 *
 * A report is sent beside work an author waits for, so nothing here throws,
 * and nothing returns a promise for a caller to wait on. Without the binding,
 * or when the counter fails, the report is lost and the work goes on.
 *
 * @version v1.6.0-beta
 */

import { LOAD_COUNTER_NAME, MINUTE_MS, type LoadReport, type LoadView } from "../../workers/load-state";
import { isD1Overload } from "~/lib/d1-overload";

type LoadEnv = Pick<Env, "LOAD">;

function counterOf(env: LoadEnv) {
  return env.LOAD ? env.LOAD.get(env.LOAD.idFromName(LOAD_COUNTER_NAME)) : null;
}

type WaitUntil = (promise: Promise<unknown>) => void;

/**
 * The way to the counter for one sender. Calls through one stub arrive in the
 * order they were made, so it is kept; a stub whose call failed may be broken,
 * so the next report takes another.
 */
export class CounterLink {
  private counter: ReturnType<typeof counterOf> = null;

  constructor(private env: () => LoadEnv) {}

  /**
   * Sends one report without waiting for it. `waitUntil` keeps it alive past
   * the answer to the author; `lost` is called when the counter does not take it.
   */
  send(waitUntil: WaitUntil, report: LoadReport, lost: () => void = () => {}): void {
    try {
      const counter = (this.counter ??= counterOf(this.env()));
      if (!counter) return;
      const sent = (async () => {
        try {
          await counter.report(report);
        } catch (err) {
          console.warn("[load] report not taken:", err instanceof Error ? err.name : "unknown");
          if (this.counter === counter) this.counter = null;
          lost();
        }
      })();
      waitUntil(sent);
    } catch {
      // The binding or the context failed; there is nobody to tell.
    }
  }
}

/** Sends one report from a request, which has no other to keep it in order with. */
export function sendLoad(env: LoadEnv, waitUntil: WaitUntil, report: LoadReport): void {
  new CounterLink(() => env).send(waitUntil, report);
}

/**
 * When a site's count is due: once a minute, except that a count falling to 0
 * is due at once. That one leaves the minute as it stands, so a person who
 * reloads the page is not missing for a minute more.
 */
export class SiteReporter {
  constructor(
    /** When a count above 0 was last due. */
    public at: number | null = null,
    /** The count last due; null when none was, or when the counter did not take it. */
    public people: number | null = null,
  ) {}

  /** Whether a count above 0 would be due, for a caller that has not counted yet. */
  ready(now: number): boolean {
    return this.at === null || now - this.at >= MINUTE_MS;
  }

  due(now: number, people: number): boolean {
    if (people === 0) {
      if (this.people === 0) return false;
    } else {
      if (!this.ready(now)) return false;
      this.at = now;
    }
    this.people = people;
    return true;
  }
}

/** `context.cloudflare`, as a loader or an action has it. The object belongs to one request. */
interface RequestBindings {
  env: LoadEnv;
  ctx?: { waitUntil(promise: Promise<unknown>): void };
}

function sendFrom(cloudflare: RequestBindings, report: LoadReport): void {
  sendLoad(cloudflare.env, (promise) => cloudflare.ctx?.waitUntil(promise), report);
}

/** Requests already counted: several loaders of one request can meet the same overload. */
const countedRequests = new WeakSet<object>();

/** Counts a request that ended in the overload error, once. Any other error is not counted. */
export function reportRefused(cloudflare: RequestBindings | undefined, err: unknown): void {
  if (!cloudflare?.env || !isD1Overload(err) || countedRequests.has(cloudflare)) return;
  countedRequests.add(cloudflare);
  sendFrom(cloudflare, { kind: "refused" });
}

/**
 * The publish answers that are an error on our side or GitHub's. Every other
 * refusal needs something from the author, or from whoever manages the
 * repository, and is not a failure of the service.
 */
export const FAILED_PUBLISH_CODES: ReadonlySet<string> = new Set([
  "publish_failed",
  "snapshot_failed",
  "snapshot_unreachable",
  "snapshot_incomplete",
  "auth_failed",
  "release_unknown",
  "config_unreadable",
  "page_unreadable",
  "objects_unreadable",
  "objects_unregistered",
  "landing_unreadable",
  "glossary_unreadable",
  "project_unreadable",
  "stories_unreadable",
]);

/** Counts a publish that failed, from the publish action's answer. */
export function reportFailedPublish(cloudflare: RequestBindings | undefined, answer: unknown): void {
  if (!cloudflare?.env || typeof answer !== "object" || answer === null) return;
  const { ok, intent, error } = answer as { ok?: unknown; intent?: unknown; error?: unknown };
  if (ok !== false || intent !== "publish" || typeof error !== "string") return;
  if (FAILED_PUBLISH_CODES.has(error)) sendFrom(cloudflare, { kind: "publish_failed" });
}

/** A page waits this long for the counter. */
const READ_LIMIT_MS = 3_000;

/** The present load, or null when the counter is absent, fails, or does not answer in time. */
export async function readLoad(env: LoadEnv): Promise<LoadView | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const counter = counterOf(env);
    if (!counter) return null;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_LIMIT_MS);
    });
    return await Promise.race([counter.read(), late]);
  } catch (err) {
    console.warn("[load] counter not read:", err instanceof Error ? err.name : "unknown");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
