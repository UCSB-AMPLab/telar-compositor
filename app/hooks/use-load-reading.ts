/**
 * useLoadReading — the System load figures, kept current.
 *
 * The first reading is the one the loader gave. While the tab is visible the
 * figures are read again every minute from `/admin/load.json` with a plain
 * fetch that is given ten seconds. Nothing is read while the tab is hidden;
 * when it becomes visible after more than a minute since the last reading, one
 * is made at once. A reading that cannot be made (no network, a time-out, a
 * server error, an answer that is not the expected JSON) or that brings no
 * figures leaves the last figures in place and marks them as failed. A 401,
 * 403, 404 or a redirect means the person is signed out or is no longer an
 * administrator: the page is loaded again once, so the server answers for
 * itself. A loader answer that replaces the first starts the state over, and a
 * reading that arrives after the page is left is ignored.
 *
 * @version v1.6.0-beta
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { LoadFigures } from "~/lib/load-reading.server";

export const LOAD_URL = "/admin/load.json";
/** The time between two readings. */
export const REFRESH_MS = 60_000;
/** The time a reading is given. */
export const READ_LIMIT_MS = 10_000;

interface Reading<T> {
  load: T | null;
  at: number;
}

type Outcome<T> = { kind: "read"; reading: Reading<T> } | { kind: "failed" } | { kind: "signed-out" };

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Whether an answer has every figure the pages show, so none of them can fail on it. */
function isReading(value: unknown): value is Reading<LoadFigures> {
  if (typeof value !== "object" || value === null) return false;
  const { load, at } = value as Partial<Reading<Partial<LoadFigures>>>;
  if (!isNumber(at) || load === undefined) return false;
  if (load === null) return true;
  return (
    ["normal", "busy", "refusing"].includes(load.state as string) &&
    [load.editing, load.refused24h, load.failedPublishes24h, load.highestToday].every(isNumber) &&
    (load.saveMs === null || isNumber(load.saveMs)) &&
    Array.isArray(load.hours) &&
    load.hours.every((hour) => typeof hour?.from === "string" && isNumber(hour.editing))
  );
}

async function readOnce<T>(signal: AbortSignal): Promise<Outcome<T>> {
  try {
    const response = await fetch(LOAD_URL, {
      redirect: "manual",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal,
    });
    if (response.type === "opaqueredirect" || [401, 403, 404].includes(response.status)) return { kind: "signed-out" };
    if (!response.ok) return { kind: "failed" };
    const body: unknown = await response.json();
    return isReading(body) ? { kind: "read", reading: body as unknown as Reading<T> } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

interface State<T> {
  /** The loader answer this state started from. */
  from: Reading<T>;
  /** The last reading that had figures. */
  good: Reading<T> & { load: T } | null;
  failed: boolean;
  updating: boolean;
}

/** A loader answer is the same while it has the same figures and the same time. */
const same = <T,>(a: Reading<T>, b: Reading<T>) => a.load === b.load && a.at === b.at;

const start = <T,>(from: Reading<T>): State<T> => ({
  from,
  good: from.load ? { load: from.load, at: from.at } : null,
  failed: false,
  updating: false,
});

export function useLoadReading<T>(
  initial: Reading<T>,
  reload: () => void = () => window.location.reload(),
): { load: T | null; at: number | null; failed: boolean; updating: boolean; refresh: () => void } {
  const [held, setHeld] = useState<State<T>>(() => start(initial));
  const state = same(held.from, initial) ? held : start(initial);
  const inFlight = useRef(false);
  const lastRead = useRef(Date.now());
  const alive = useRef(true);
  const reloaded = useRef(false);
  const aborter = useRef<AbortController | null>(null);
  const reloadRef = useRef(reload);
  const fromRef = useRef(initial);
  useEffect(() => {
    fromRef.current = initial;
    reloadRef.current = reload;
  });

  const refresh = useCallback(async () => {
    if (inFlight.current || !alive.current) return;
    inFlight.current = true;
    lastRead.current = Date.now();
    const from = fromRef.current;
    const controller = new AbortController();
    aborter.current = controller;
    const limit = setTimeout(() => controller.abort(), READ_LIMIT_MS);
    setHeld((s) => ({ ...(same(s.from, from) ? s : start(from)), updating: true }));
    const outcome = await readOnce<T>(controller.signal);
    clearTimeout(limit);
    inFlight.current = false;
    if (!alive.current) return;
    if (outcome.kind === "signed-out") {
      if (!reloaded.current) {
        reloaded.current = true;
        reloadRef.current();
      }
      setHeld((s) => ({ ...s, updating: false }));
      return;
    }
    setHeld((s) => {
      const base = same(s.from, from) ? s : start(from);
      if (outcome.kind === "read" && outcome.reading.load) {
        return { ...base, good: { load: outcome.reading.load, at: outcome.reading.at }, failed: false, updating: false };
      }
      return { ...base, failed: true, updating: false };
    });
  }, []);

  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      clearInterval(timer);
      timer = undefined;
    };
    const begin = () => {
      stop();
      timer = setInterval(() => void refresh(), REFRESH_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") return stop();
      if (Date.now() - lastRead.current > REFRESH_MS) void refresh();
      begin();
    };
    if (document.visibilityState === "visible") begin();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive.current = false;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      aborter.current?.abort();
    };
  }, [refresh]);

  return {
    load: state.good?.load ?? null,
    at: state.good?.at ?? null,
    failed: state.failed,
    updating: state.updating,
    refresh: () => void refresh(),
  };
}
