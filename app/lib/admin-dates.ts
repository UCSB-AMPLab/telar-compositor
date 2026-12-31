/**
 * This module writes the dates of the administrator pages. The loaders call it
 * with the reader's language, so the page holds text and no date is written
 * again in the browser.
 *
 * Every day is a UTC day, because the permanent counts hold UTC days and a
 * timestamp of the same day has to read the same way. A value that is not a
 * date reads as none.
 *
 * @version v1.6.0-beta
 */

import { formatRelative } from "~/lib/format-relative";

const DAY_MS = 86_400_000;

const capitalized = (text: string, locale: string): string => text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

/** "Dec 4, 2026", from a timestamp or a day; null for no date. */
export function dateLabel(value: string | null, locale: string): string | null {
  const ms = value ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) return null;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(ms);
}

/** "Today", "Yesterday", or the date. */
export function dayLabel(value: string | null, locale: string, now: Date): string | null {
  const ms = value ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) return null;
  const days = Math.floor(ms / DAY_MS) - Math.floor(now.getTime() / DAY_MS);
  if (days !== 0 && days !== -1) return dateLabel(value, locale);
  return capitalized(new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day"), locale);
}

/** "3 hours ago", or the date after a month. */
export function agoLabel(value: string, locale: string, now: Date): string {
  return capitalized(formatRelative(value, { locale, now: now.getTime() }), locale);
}
