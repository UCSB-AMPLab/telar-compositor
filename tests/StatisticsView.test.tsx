// @vitest-environment jsdom

/**
 * The statistics page body: range links, totals, one chart for each figure
 * with a table of the same numbers for screen readers, the teaching table,
 * and the CSV link for the range on screen.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}:${JSON.stringify(opts)}` : key),
    i18n: { language: "en" },
  }),
}));

import { StatisticsView } from "~/components/features/admin/StatisticsView";
import type { Statistics } from "~/lib/statistics.server";

afterEach(cleanup);

function stats(over: Partial<Statistics> = {}): Statistics {
  return {
    range: { from: "2026-03-01", to: "2026-12-29", step: "month", key: "all" },
    totals: {
      people: 223,
      sites: 240,
      sitesPublished: 163,
      publishes: 463,
      publishesSince: "2026-06-07",
      objects: 1367,
      objectsLinked: 245,
      objectsUploaded: 1122,
    },
    newPeople: { start: "2026-03-01", points: [{ label: "2026-03", value: 23 }, { label: "2026-04", value: 59 }] },
    newSites: { start: "2026-03-01", points: [{ label: "2026-03", value: 19 }, { label: "2026-04", value: 52 }] },
    editors: { start: "2026-06-07", points: [{ label: "2026-06", value: 42 }, { label: "2026-07", value: 0 }] },
    publishes: {
      start: "2026-04-02",
      points: [{ label: "2026-04", value: 148, recovered: true }, { label: "2026-05", value: 51 }],
    },
    editorsInRange: { count: 51, since: null },
    teaching: [
      { from: "2026-07-01", to: "2026-12-31", current: true, instructors: 1, courses: 2, studentSites: 3, students: 4 },
      { from: "2026-01-01", to: "2026-06-30", current: false, instructors: 0, courses: 0, studentSites: 0, students: 0 },
    ],
    ...over,
  };
}

describe("StatisticsView", () => {
  it("links each range and marks the one on screen", () => {
    render(<StatisticsView stats={stats()} basePath="/admin/statistics" />);
    const nav = screen.getByRole("navigation", { name: "statistics.range_nav" });
    const link = (key: string) => within(nav).getByText(key).closest("a")!;
    expect(link("statistics.range_all").getAttribute("href")).toBe("/admin/statistics?range=all");
    expect(link("statistics.range_all").getAttribute("aria-current")).toBe("page");
    expect(link("statistics.range_year").getAttribute("aria-current")).toBeNull();
    expect(link("statistics.range_month").getAttribute("href")).toBe("/admin/statistics?range=month");
    expect(link("statistics.range_term").getAttribute("href")).toBe("/admin/statistics?range=term");
  });

  it("downloads the CSV for the range on screen, including chosen dates", () => {
    const { rerender } = render(<StatisticsView stats={stats()} />);
    expect(screen.getByText("statistics.download_csv").closest("a")!.getAttribute("href")).toBe("/admin/statistics.csv?range=all");
    rerender(
      <StatisticsView stats={stats({ range: { from: "2026-05-01", to: "2026-05-31", step: "day", key: "dates" } })} />,
    );
    expect(screen.getByText("statistics.download_csv").closest("a")!.getAttribute("href")).toBe("/admin/statistics.csv?range=dates&from=2026-05-01&to=2026-05-31");
  });

  it("shows the four totals with their notes", () => {
    render(<StatisticsView stats={stats()} />);
    expect(screen.getByText("223")).toBeTruthy();
    expect(screen.getByText("240")).toBeTruthy();
    expect(screen.getByText("463")).toBeTruthy();
    expect(screen.getByText("1,367")).toBeTruthy();
    expect(screen.getByText(/statistics.total_sites_note.*"published":"163"/)).toBeTruthy();
    expect(screen.getByText(/statistics.total_objects_note.*"linked":"245".*"uploaded":"1,122"/)).toBeTruthy();
  });

  it("draws four charts, each with its start date and a table of its numbers", () => {
    render(<StatisticsView stats={stats()} />);
    const charts = screen.getAllByRole("figure");
    expect(charts).toHaveLength(4);
    expect(within(charts[0]).getByText(/statistics.complete_since.*March 1, 2026/)).toBeTruthy();
    expect(within(charts[2]).getByText(/statistics.recorded_since.*June 7, 2026/)).toBeTruthy();
    const table = within(charts[2]).getByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows.map((r) => r.textContent)).toEqual([
      "statistics.table_periodstatistics.table_count",
      "June 202642",
      "July 20260",
    ]);
  });

  it("labels the columns with their values and hides the bars from assistive technology", () => {
    render(<StatisticsView stats={stats()} />);
    const chart = screen.getAllByRole("figure")[0];
    const bars = chart.querySelector("[aria-hidden='true']") as HTMLElement;
    expect(bars.textContent).toContain("23");
    expect(bars.textContent).toContain("59");
  });

  it("says when a figure has no records yet", () => {
    render(<StatisticsView stats={stats({ publishes: { start: null, points: [] } })} />);
    expect(screen.getByText("statistics.no_records")).toBeTruthy();
    expect(screen.getAllByRole("figure")[3].querySelector("table")).toBeNull();
  });

  it("hatches a column with recovered figures and explains the hatching only then", () => {
    const { container, rerender } = render(<StatisticsView stats={stats()} />);
    expect(container.querySelector("[data-bar='2026-04'][style*='gradient']")).not.toBeNull();
    expect(container.querySelector("[data-bar='2026-05'][style*='gradient']")).toBeNull();
    expect(screen.getAllByText("statistics.recovered_note")).toHaveLength(1);
    rerender(<StatisticsView stats={stats({ publishes: { start: "2026-06-07", points: [{ label: "2026-06", value: 1 }] } })} />);
    expect(screen.queryByText("statistics.recovered_note")).toBeNull();
  });

  it("labels only the tallest column when a chart has many", () => {
    const points = Array.from({ length: 30 }, (_, i) => ({
      label: `2026-12-${String(i + 1).padStart(2, "0")}`,
      value: i === 7 ? 9 : 1,
    }));
    render(
      <StatisticsView
        stats={stats({
          range: { from: "2026-12-01", to: "2026-12-30", step: "day", key: "month" },
          newPeople: { start: "2026-03-01", points },
        })}
      />,
    );
    const bars = screen.getAllByRole("figure")[0].querySelector("[aria-hidden='true']") as HTMLElement;
    expect(bars.textContent).toBe("9");
    // The title, and the caption of the table that repeats the chart.
    expect(screen.getAllByText("statistics.chart_new_people_day")).toHaveLength(2);
  });

  it("says which days the figures cover, and names the month the range cuts", () => {
    const cut = (label: string) => ({ label, value: 1, partial: true as const });
    const { container, rerender } = render(<StatisticsView stats={stats()} />);
    const line = () => container.querySelector("section[aria-labelledby='statistics-activity'] p")!.textContent!;
    expect(line()).toContain('statistics.figures_from:{"from":"March 1","to":"December 29, 2026"}');
    expect(line()).not.toContain("statistics.partial");
    rerender(<StatisticsView stats={stats({ newPeople: { start: "2026-03-01", points: [{ label: "2026-03", value: 1 }, cut("2026-12")] } })} />);
    expect(line()).toContain('statistics.partial_one:{"month":"December"}');
    rerender(
      <StatisticsView
        stats={stats({ newPeople: { start: "2026-03-01", points: [cut("2026-03"), cut("2026-12")] }, newSites: { start: "2026-03-01", points: [cut("2026-12")] } })}
      />,
    );
    expect(line()).toContain('statistics.partial_two:{"first":"March","last":"December"}');
    // A range of days has no month to name.
    rerender(<StatisticsView stats={stats({ range: { from: "2026-12-01", to: "2026-12-29", step: "day", key: "dates" } })} />);
    expect(line()).not.toContain("statistics.partial");
  });

  it("does not hatch a partial month", () => {
    const { container } = render(
      <StatisticsView stats={stats({ newPeople: { start: "2026-03-01", points: [{ label: "2026-12", value: 4, partial: true }] } })} />,
    );
    expect(container.querySelector("[data-bar='2026-12']")!.getAttribute("style")).not.toContain("gradient");
  });

  it("gives every chart a closed disclosure with its figures", () => {
    const { container } = render(<StatisticsView stats={stats()} />);
    const figures = [...container.querySelectorAll("figure")];
    expect(figures).toHaveLength(4);
    for (const figure of figures) {
      const details = figure.querySelector("details")!;
      expect(details.open).toBe(false);
      expect(details.querySelector("summary")!.textContent).toBe("statistics.show_figures");
      expect(details.querySelector("table")).not.toBeNull();
    }
  });

  it("holds the teaching table in a keyboard-reachable region named for it", () => {
    render(<StatisticsView stats={stats()} />);
    const region = screen.getByRole("region", { name: "statistics.teaching_title" });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(within(region).getByRole("table")).toBeTruthy();
  });

  it("lists each term of the teaching table with its figures", () => {
    render(<StatisticsView stats={stats()} />);
    const rows = screen.getAllByRole("row");
    const current = rows.find((r) => r.textContent?.includes("statistics.term_current"))!;
    expect(within(current).getAllByRole("cell").map((c) => c.textContent)).toEqual(["1", "2", "3", "4"]);
    expect(current.textContent).toContain('"start":"July","end":"December","year":"2026"');
    expect(rows.some((r) => r.textContent?.includes("statistics.term_previous"))).toBe(true);
  });
  it("puts the figures that follow the dates under Activity, between the totals and Teaching", () => {
    const { container } = render(<StatisticsView stats={stats()} />);
    const headings = [...container.querySelectorAll("h1, h2")].map((h) => [h.tagName, h.textContent]);
    expect(headings).toEqual([
      ["H1", "statistics.title"],
      ["H2", "statistics.totals_title"],
      ["H2", "statistics.activity_title"],
      ["H2", "statistics.teaching_title"],
    ]);
    const totals = screen.getByRole("region", { name: "statistics.totals_title" });
    const activity = screen.getByRole("region", { name: "statistics.activity_title" });
    expect(within(totals).getAllByText(/^statistics\.total_/).length).toBeGreaterThan(0);
    expect(within(totals).queryByRole("navigation")).toBeNull();
    expect(within(activity).getByRole("navigation", { name: "statistics.range_nav" })).toBeTruthy();
    expect(within(activity).getByText("statistics.download_csv")).toBeTruthy();
    expect(activity.querySelectorAll("figure")).toHaveLength(4);
    expect(within(activity).queryByText("223")).toBeNull();
  });

  it("says that the teaching table does not follow the dates", () => {
    render(<StatisticsView stats={stats()} />);
    expect(screen.getByText("statistics.teaching_note")).toBeTruthy();
  });

  it("states the different people who edited over the range, above the charts", () => {
    const { container } = render(<StatisticsView stats={stats()} />);
    const sentence = screen.getByText('statistics.editors_total:{"count":51,"from":"March 1","to":"December 29, 2026"}');
    const firstChart = container.querySelector("figure")!;
    expect(sentence.compareDocumentPosition(firstChart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sentence.textContent).not.toContain("editors_since");
  });

  it("says from when the people are counted when the records of edits began after the first day", () => {
    render(<StatisticsView stats={stats({ editorsInRange: { count: 51, since: "2026-06-07" } })} />);
    const sentence = screen.getByText(/statistics\.editors_total:/);
    expect(sentence.textContent).toContain('statistics.editors_since:{"date":"June 7, 2026"}');
  });

  it("keeps the number of people who edited out of the CSV link", () => {
    render(<StatisticsView stats={stats()} />);
    expect(screen.getByText("statistics.download_csv").closest("a")!.getAttribute("href")).not.toContain("51");
  });
});
