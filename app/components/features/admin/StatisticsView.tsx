/**
 * StatisticsView — the body of the administrators' statistics page, in three
 * parts. Totals are the figures of today. Activity holds the range links, the
 * download, the different people who edited over the range, and four charts:
 * the only figures that follow the dates. Teaching is the current and the
 * previous term, whatever the dates.
 *
 * It takes the loader's figures as props and reads nothing itself. The range
 * links and the date form are plain links and a GET form, so the page works
 * without scripts.
 *
 * @version v1.6.0-beta
 */

import { useTranslation } from "react-i18next";

import { BarSeries, formatDay } from "~/components/features/admin/BarSeries";
import type { RangeKey, Statistics, TeachingRow } from "~/lib/statistics.server";

interface StatisticsViewProps {
  stats: Statistics;
  /** The page's path; the CSV is served from the same path with `.csv` added. */
  basePath?: string;
}

const RANGES: Array<{ key: Exclude<RangeKey, "dates">; label: string }> = [
  { key: "all", label: "statistics.range_all" },
  { key: "year", label: "statistics.range_year" },
  { key: "term", label: "statistics.range_term" },
  { key: "month", label: "statistics.range_month" },
];

function TotalTile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-5">
      <p className="text-sm text-fg-muted">{label}</p>
      <p className="mt-1 font-heading text-3xl font-bold text-charcoal">{value}</p>
      <p className="mt-1 text-sm text-fg-muted">{note}</p>
    </div>
  );
}

export function StatisticsView({ stats, basePath = "/admin/statistics" }: StatisticsViewProps) {
  const { t, i18n } = useTranslation("admin");
  const language = i18n.language;
  const { range, totals } = stats;
  const figure = (v: number) => v.toLocaleString(language);
  const monthly = range.step === "month";

  const query =
    range.key === "dates"
      ? `range=dates&from=${range.from}&to=${range.to}`
      : `range=${range.key}`;

  // The months the range cuts, from any chart: all charts cover the same days.
  const partialMonths = [
    ...new Set(
      [stats.newPeople, stats.newSites, stats.editors, stats.publishes].flatMap((series) =>
        series.points.filter((p) => p.partial).map((p) => p.label),
      ),
    ),
  ].sort();
  const sameYear = range.from.slice(0, 4) === range.to.slice(0, 4);
  const dayFormat = (day: string, withYear: boolean) =>
    new Intl.DateTimeFormat(language, {
      month: "long",
      day: "numeric",
      ...(withYear ? { year: "numeric" as const } : {}),
      timeZone: "UTC",
    }).format(new Date(`${day}T00:00:00Z`));
  const rangeFrom = dayFormat(range.from, !sameYear);
  const rangeTo = dayFormat(range.to, true);
  const monthName = (label: string) =>
    new Intl.DateTimeFormat(language, {
      month: "long",
      ...(sameYear ? {} : { year: "numeric" as const }),
      timeZone: "UTC",
    }).format(new Date(`${label}-01T00:00:00Z`));

  const termLabel = (row: TeachingRow) =>
    t("statistics.term_range", {
      start: new Intl.DateTimeFormat(language, { month: "long", timeZone: "UTC" }).format(new Date(`${row.from}T00:00:00Z`)),
      end: new Intl.DateTimeFormat(language, { month: "long", timeZone: "UTC" }).format(new Date(`${row.to}T00:00:00Z`)),
      year: row.from.slice(0, 4),
    });

  const editorsSentence = (
    <p className="text-sm text-charcoal">
      {t("statistics.editors_total", { count: stats.editorsInRange.count, from: rangeFrom, to: rangeTo })}
      {stats.editorsInRange.since !== null &&
        ` ${t("statistics.editors_since", { date: formatDay(stats.editorsInRange.since, language, "long") })}`}
    </p>
  );

  return (
    <div className="min-w-0 space-y-8">
      <header>
        <h1 className="font-heading text-2xl font-bold text-charcoal">{t("statistics.title")}</h1>
      </header>

      <section aria-labelledby="statistics-totals" className="space-y-3">
        <h2 id="statistics-totals" className="font-heading text-lg font-semibold text-charcoal">{t("statistics.totals_title")}</h2>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <TotalTile label={t("statistics.total_people")} value={figure(totals.people)} note={t("statistics.total_people_note")} />
          <TotalTile
            label={t("statistics.total_sites")}
            value={figure(totals.sites)}
            note={t("statistics.total_sites_note", { published: figure(totals.sitesPublished) })}
          />
          <TotalTile
            label={t("statistics.total_publishes")}
            value={figure(totals.publishes)}
            note={
              totals.publishesSince === null
                ? t("statistics.total_publishes_none")
                : t("statistics.total_publishes_note", { date: formatDay(totals.publishesSince, language, "long") })
            }
          />
          <TotalTile
            label={t("statistics.total_objects")}
            value={figure(totals.objects)}
            note={t("statistics.total_objects_note", { linked: figure(totals.objectsLinked), uploaded: figure(totals.objectsUploaded) })}
          />
        </div>
      </section>

      <section aria-labelledby="statistics-activity" className="space-y-4">
        <h2 id="statistics-activity" className="font-heading text-lg font-semibold text-charcoal">{t("statistics.activity_title")}</h2>
        <p className="text-sm text-fg-muted">
          {t("statistics.figures_from", { from: rangeFrom, to: rangeTo })}
          {partialMonths.length === 1 && ` ${t("statistics.partial_one", { month: monthName(partialMonths[0]) })}`}
          {partialMonths.length === 2 &&
            ` ${t("statistics.partial_two", { first: monthName(partialMonths[0]), last: monthName(partialMonths[1]) })}`}
        </p>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <nav aria-label={t("statistics.range_nav")} className="flex min-w-0 flex-wrap items-start gap-2">
            {RANGES.map(({ key, label }) => (
              <a
                key={key}
                href={`${basePath}?range=${key}`}
                aria-current={range.key === key ? "page" : undefined}
                className={`rounded-[0.375rem] border px-3 py-1.5 font-heading text-sm text-charcoal ${
                  range.key === key ? "border-anil-deep bg-anil-pale" : "border-border bg-surface hover:bg-cream"
                }`}
              >
                {t(label)}
              </a>
            ))}
            <details className="relative" open={range.key === "dates"}>
              <summary
                className={`cursor-pointer list-none rounded-[0.375rem] border px-3 py-1.5 font-heading text-sm text-charcoal ${
                  range.key === "dates" ? "border-anil-deep bg-anil-pale" : "border-border bg-surface hover:bg-cream"
                }`}
              >
                {t("statistics.range_dates")}
              </summary>
              <form method="get" action={basePath} className="mt-2 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-3">
                <input type="hidden" name="range" value="dates" />
                <label className="text-sm text-charcoal">
                  {t("statistics.date_from")}
                  <input type="date" name="from" required defaultValue={range.from} className="mt-1 block rounded-[0.375rem] border border-border px-2 py-1" />
                </label>
                <label className="text-sm text-charcoal">
                  {t("statistics.date_to")}
                  <input type="date" name="to" required defaultValue={range.to} className="mt-1 block rounded-[0.375rem] border border-border px-2 py-1" />
                </label>
                <button type="submit" className="rounded-[0.375rem] border border-border bg-surface px-3 py-1.5 font-heading text-sm text-charcoal hover:bg-cream">
                  {t("statistics.date_apply")}
                </button>
              </form>
            </details>
          </nav>
          <a
            href={`${basePath}.csv?${query}`}
            download
            className="rounded-[0.375rem] border border-border bg-surface px-3 py-1.5 font-heading text-sm text-charcoal hover:bg-cream"
          >
            {t("statistics.download_csv")}
          </a>
        </div>
        {editorsSentence}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
          <BarSeries title={monthly ? t("statistics.chart_new_people_month") : t("statistics.chart_new_people_day")} series={stats.newPeople} step={range.step} kind="complete" />
          <BarSeries title={monthly ? t("statistics.chart_new_sites_month") : t("statistics.chart_new_sites_day")} series={stats.newSites} step={range.step} kind="complete" />
          <BarSeries title={monthly ? t("statistics.chart_editors_month") : t("statistics.chart_editors_day")} series={stats.editors} step={range.step} kind="recorded" />
          <BarSeries title={monthly ? t("statistics.chart_publishes_month") : t("statistics.chart_publishes_day")} series={stats.publishes} step={range.step} kind="recorded" />
        </div>
      </section>

      <section>
        <h2 className="font-heading text-lg font-semibold text-charcoal">{t("statistics.teaching_title")}</h2>
        <p className="mt-1 text-sm text-fg-muted">{t("statistics.teaching_note")}</p>
        <div
          role="region"
          tabIndex={0}
          aria-label={t("statistics.teaching_title")}
          className="mt-3 overflow-x-auto rounded-lg border border-border bg-surface"
        >
          <table className="w-full text-xs sm:text-sm">
            <thead className="bg-cream text-left font-heading text-fg-muted">
              <tr>
                <th scope="col" className="w-24 px-2 py-3 text-[11px] font-semibold sm:w-auto sm:px-4 sm:text-sm">{t("statistics.teaching_term")}</th>
                <th scope="col" className="px-1 py-3 text-right text-[11px] font-semibold sm:text-sm sm:px-4">{t("statistics.teaching_instructors")}</th>
                <th scope="col" className="px-1 py-3 text-right text-[11px] font-semibold sm:text-sm sm:px-4">{t("statistics.teaching_courses")}</th>
                <th scope="col" className="px-1 py-3 text-right text-[11px] font-semibold sm:text-sm sm:px-4">{t("statistics.teaching_sites")}</th>
                <th scope="col" className="px-1 py-3 text-right text-[11px] font-semibold sm:text-sm sm:px-4">{t("statistics.teaching_students")}</th>
              </tr>
            </thead>
            <tbody>
              {stats.teaching.map((row) => (
                <tr key={row.from} className="border-t border-border text-charcoal">
                  <th scope="row" className="px-2 py-3 text-left font-normal sm:px-4">
                    {termLabel(row)}
                    <span className="block text-fg-muted">
                      {t(row.current ? "statistics.term_current" : "statistics.term_previous")}
                    </span>
                  </th>
                  <td className="px-1 py-3 text-right sm:px-4">{figure(row.instructors)}</td>
                  <td className="px-1 py-3 text-right sm:px-4">{figure(row.courses)}</td>
                  <td className="px-1 py-3 text-right sm:px-4">{figure(row.studentSites)}</td>
                  <td className="px-1 py-3 text-right sm:px-4">{figure(row.students)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
