/**
 * BarSeries — one bar chart of counts over days or months, drawn in HTML.
 *
 * One hue; every column is labelled with its value when there are 16 or
 * fewer, and only the tallest is when there are more. The columns are hidden
 * from assistive technology. A disclosure under the chart holds a table of
 * the same numbers, closed until someone opens it, so that a reader of
 * screen, keyboard or assistive technology can get every figure. The note
 * under the chart gives the day its records start. A column that includes
 * figures recovered from history is hatched.
 *
 * @version v1.6.0-beta
 */

import { useTranslation } from "react-i18next";

import type { Series, Step } from "~/lib/statistics.server";

/** The tallest bar, in pixels. */
const BAR_AREA = 128;
/** Charts with at most this many columns label every one. */
const LABEL_ALL_UP_TO = 16;

interface BarSeriesProps {
  title: string;
  series: Series;
  step: Step;
  /** "complete" for figures kept from the start of the records, "recorded" otherwise. */
  kind: "complete" | "recorded";
}

export function formatDay(day: string, language: string, style: "long" | "month"): string {
  const options: Intl.DateTimeFormatOptions =
    style === "long"
      ? { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
      : { month: "long", year: "numeric", timeZone: "UTC" };
  return new Intl.DateTimeFormat(language, options).format(new Date(`${day}T00:00:00Z`));
}

function columnLabel(label: string, step: Step, language: string, withYear: boolean): string {
  if (step === "day") {
    return new Intl.DateTimeFormat(language, { day: "numeric", month: "short", timeZone: "UTC" }).format(
      new Date(`${label}T00:00:00Z`),
    );
  }
  return new Intl.DateTimeFormat(language, {
    month: "short",
    ...(withYear ? { year: "2-digit" as const } : {}),
    timeZone: "UTC",
  }).format(new Date(`${label}-01T00:00:00Z`));
}

const HATCH = "repeating-linear-gradient(135deg, rgba(255,255,255,0.55) 0 2px, transparent 2px 5px)";

export function BarSeries({ title, series, step, kind }: BarSeriesProps) {
  const { t, i18n } = useTranslation("admin");
  const language = i18n.language;
  const { points } = series;
  const max = points.reduce((m, p) => Math.max(m, p.value), 0);
  const peak = points.findIndex((p) => p.value === max);
  const labelAll = points.length <= LABEL_ALL_UP_TO;
  const axisEvery = labelAll ? 1 : Math.ceil(points.length / 5);
  const withYear = step === "month" && points.length > 0 && points[0].label.slice(0, 4) !== points[points.length - 1].label.slice(0, 4);
  // Many columns are a few pixels wide, so the gap narrows with them.
  const gap = points.length > 31 ? 1 : 4;
  const anyRecovered = points.some((p) => p.recovered);

  return (
    <figure className="rounded-lg border border-border bg-surface p-5">
      <figcaption className="font-heading text-base font-semibold text-charcoal">{title}</figcaption>

      {points.length > 0 && (
        <>
          <div aria-hidden="true" className="mt-4 flex items-end border-b border-border-strong" style={{ height: BAR_AREA + 20, gap }}>
            {points.map((p, i) => (
              <div key={p.label} className="flex min-w-0 flex-1 flex-col items-center justify-end">
                <span className="mb-0.5 h-4 whitespace-nowrap text-xs leading-4 text-charcoal">
                  {labelAll || i === peak ? p.value.toLocaleString(language) : ""}
                </span>
                <div
                  data-bar={p.label}
                  className="w-full max-w-10 rounded-t-[4px] bg-anil-deep"
                  style={{
                    height: p.value > 0 ? Math.max(2, Math.round((p.value / max) * BAR_AREA)) : 0,
                    ...(p.recovered ? { backgroundImage: HATCH } : {}),
                  }}
                />
              </div>
            ))}
          </div>
          <div aria-hidden="true" className="mt-1 flex" style={{ gap }}>
            {points.map((p, i) => {
              // A label is wider than its column, so it overflows the column. In a
              // crowded chart the ones near either end are anchored to the edge
              // instead of centred, which keeps them inside the card.
              const crowded = points.length > LABEL_ALL_UP_TO;
              const place =
                crowded && i / points.length < 0.08
                  ? "left-0"
                  : crowded && (i + 1) / points.length > 0.92
                    ? "right-0"
                    : "left-1/2 -translate-x-1/2";
              return (
                <span key={p.label} className="relative h-4 min-w-0 flex-1 text-xs text-fg-muted">
                  {i % axisEvery === 0 && (
                    <span className={`absolute top-0 whitespace-nowrap ${place}`}>
                      {columnLabel(p.label, step, language, withYear)}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-fg-muted">{t("statistics.show_figures")}</summary>
            <table className="mt-2 w-full">
              <caption className="sr-only">{title}</caption>
              <thead>
                <tr className="text-left text-fg-muted">
                  <th scope="col" className="py-1 pr-3 font-normal">{t("statistics.table_period")}</th>
                  <th scope="col" className="py-1 text-right font-normal">{t("statistics.table_count")}</th>
                </tr>
              </thead>
              <tbody>
                {points.map((p) => (
                  <tr key={p.label} className="border-t border-border text-charcoal">
                    <th scope="row" className="py-1 pr-3 text-left font-normal">
                      {formatDay(step === "month" ? `${p.label}-01` : p.label, language, step === "month" ? "month" : "long")}
                    </th>
                    <td className="py-1 text-right">{p.value.toLocaleString(language)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}

      <p className="mt-3 text-sm text-fg-muted">
        {series.start === null
          ? t("statistics.no_records")
          : t(kind === "complete" ? "statistics.complete_since" : "statistics.recorded_since", {
              date: formatDay(series.start, language, "long"),
            })}
      </p>
      {anyRecovered && <p className="mt-1 text-sm text-fg-muted">{t("statistics.recovered_note")}</p>}
    </figure>
  );
}
