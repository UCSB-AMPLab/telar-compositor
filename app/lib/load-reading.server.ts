/**
 * The System load reading, as the page and its address for rereading give it:
 * the counter's figures with the day by the hour, labelled in the reader's
 * language, and the time they were read.
 *
 * @version v1.6.0-beta
 */

import { getLocale } from "~/i18n/i18next.server";
import { readLoad } from "~/lib/load-report";
import type { LoadPoint, LoadView } from "../../workers/load-state";

/** Points of ten minutes in one column of the chart. */
const POINTS_IN_COLUMN = 6;

/** One column an hour, each with the highest count in it and the time it starts, in UTC. */
function hoursOf(series: LoadPoint[], locale: string): Array<{ from: string; editing: number }> {
  const format = new Intl.DateTimeFormat(locale, {
    weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "UTC",
  });
  const hours = [];
  for (let i = 0; i < series.length; i += POINTS_IN_COLUMN) {
    const points = series.slice(i, i + POINTS_IN_COLUMN);
    hours.push({ from: format.format(new Date(points[0].at)), editing: Math.max(...points.map((p) => p.editing)) });
  }
  return hours;
}

export type LoadFigures = Omit<LoadView, "series"> & { hours: Array<{ from: string; editing: number }> };
export interface LoadReading {
  /** Null when the counter is absent, fails, or does not answer in time. */
  load: LoadFigures | null;
  /** When it was read, in milliseconds since the epoch. */
  at: number;
}

/** What the page and `/admin/load.json` both answer. */
export async function readLoadReading(env: Env, request: Request): Promise<LoadReading> {
  const view = await readLoad(env);
  const at = Date.now();
  if (!view) return { load: null, at };
  const { series, ...figures } = view;
  return { load: { ...figures, hours: hoursOf(series, await getLocale(request)) }, at };
}
