// @vitest-environment jsdom

/**
 * The System load page and the overview's line about it: the figures of the
 * counter, the last day by the hour, and what both say when there are none.
 *
 * @version v1.6.0-beta
 */

import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { createInstance, type i18n } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import resources from "~/i18n/locales";
import { LoadLine } from "~/components/features/admin/LoadState";
import AdminLoad, { loader } from "~/routes/_admin.load";
import AdminOverview from "~/routes/_admin._index";
import type { LoadView } from "../workers/load-state";

const START = Date.UTC(2026, 11, 28, 9, 20);
const view = (over: Partial<LoadView> = {}): LoadView => ({
  state: "normal", editing: 12, refused24h: 3, failedPublishes24h: 4, saveMs: 240, highestToday: 24,
  series: Array.from({ length: 144 }, (_, i) => ({ at: START + i * 600_000, editing: i === 7 ? 24 : i === 8 ? 5 : 0 })),
  ...over,
});

let i18next: i18n;
beforeAll(async () => {
  i18next = createInstance();
  await i18next.use(initReactI18next).init({ resources, lng: "en", defaultNS: "common", interpolation: { escapeValue: false } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const administrator = { id: 1, admin_since: "2026-01-01T00:00:00Z", deleted_at: null };
const load = (LOAD?: unknown) =>
  loader({
    request: new Request("https://compositor.test/admin/load"),
    context: { get: () => administrator, cloudflare: { env: { LOAD } } },
  } as unknown as Parameters<typeof loader>[0]);
const counter = (read: () => Promise<LoadView>) => ({ idFromName: () => "id", get: () => ({ read }) });

const show = (node: React.ReactNode) =>
  render(<I18nextProvider i18n={i18next}><MemoryRouter>{node}</MemoryRouter></I18nextProvider>);
const page = async (LOAD?: unknown) => show(<AdminLoad loaderData={await load(LOAD)} />);
const NOT_AVAILABLE = /figures for system load are not available/;

describe("the System load page", () => {
  it("shows the state and the counter's figures", async () => {
    await page(counter(async () => view()));
    expect(screen.getByText(/^12 people are editing, on sites opened or changed in the last 10 minutes\. In tests, the Compositor worked for 300 at once and began refusing work between 350 and 450\.$/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "People editing: 12. Tested with 300." })).toBeTruthy();
    for (const [label, value] of [["Refused", "3"], ["Failed publishes", "4"], ["Time to save", "240 ms"], ["Highest today", "24"]]) {
      expect(within(screen.getByText(label).parentElement!).getByText(value)).toBeTruthy();
    }
    expect(screen.queryByText(NOT_AVAILABLE)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "System load" })).toBeTruthy();
    expect(screen.getByText("Refusing work").className).toMatch(/(^| )border border-/);
  });

  it("draws one column an hour with its highest count, and lists the same hours", async () => {
    const { container } = await page(counter(async () => view()));
    expect(container.querySelectorAll("[data-hour]")).toHaveLength(24);
    expect(screen.getByText("Highest: 24")).toBeTruthy();
    const rows = within(screen.getByRole("table", { name: "People editing, last 24 hours", hidden: true })).getAllByRole("row", { hidden: true });
    expect(rows).toHaveLength(25);
    expect(rows[2].textContent).toMatch(/^Mon,? 10:20\sAM24$/);
  });

  it("says when nothing was saved in the last hour", async () => {
    await page(counter(async () => view({ saveMs: null, editing: 1 })));
    expect(screen.getByText("nothing saved in the last hour")).toBeTruthy();
    expect(screen.getByText(/^1 person is editing, on sites opened/)).toBeTruthy();
  });

  it("the page says load is not available when LOAD is absent or fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const LOAD of [undefined, counter(async () => { throw new Error("down"); })]) {
      await page(LOAD);
      expect(screen.getByText(NOT_AVAILABLE)).toBeTruthy();
      expect(screen.queryByText("Failed publishes")).toBeNull();
      expect(screen.getByText("What each state means")).toBeTruthy();
      cleanup();
    }
  });
});

const timeOf = (at: number) => new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(at);
const READ_AT = Date.UTC(2026, 11, 29, 15, 42, 10);

describe("the loader", () => {
  it("says when the figures were read, whether or not there are any", async () => {
    const before = Date.now();
    const present = await load(counter(async () => view()));
    const absent = await load(undefined);
    expect(present.at).toBeGreaterThanOrEqual(before);
    expect(absent.at).toBeGreaterThanOrEqual(before);
  });
});

describe("keeping the page current", () => {
  const goodReading = async () => (await load(counter(async () => view()))).load;

  it("says at what time the figures were read, in the reader's time, and offers to update them now", async () => {
    show(<AdminLoad loaderData={{ load: await goodReading(), at: READ_AT }} />);
    expect(await screen.findByText(`Updated at ${timeOf(READ_AT)}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update now" }).hasAttribute("disabled")).toBe(false);
  });

  it("has the time only after the page has mounted, so the server and the browser cannot disagree", async () => {
    const { renderToString } = await import("react-dom/server");
    const { StaticRouter } = await import("react-router");
    const figures = await goodReading();
    expect(figures).not.toBeNull();
    const html = renderToString(
      <I18nextProvider i18n={i18next}>
        <StaticRouter location="/"><AdminLoad loaderData={{ load: figures, at: READ_AT }} /></StaticRouter>
      </I18nextProvider>,
    );
    expect(html).toContain("People editing");
    expect(html).not.toContain("Updated at");
    expect(html).not.toContain(timeOf(READ_AT));
  });

  it("says the figures are not available when none has ever been read, and still offers an update", async () => {
    await page(undefined);
    expect(screen.getByText(NOT_AVAILABLE)).toBeTruthy();
    expect(screen.queryByText(/The latest update failed/)).toBeNull();
    expect(screen.getByRole("button", { name: "Update now" })).toBeTruthy();
  });

  it("keeps the last figures and says from when they are when an update fails, and allows another", async () => {
    const figures = await goodReading();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("oops", { status: 503 })));
    show(<AdminLoad loaderData={{ load: figures, at: READ_AT }} />);
    const button = screen.getByRole("button", { name: "Update now" });
    await act(async () => { button.click(); });
    expect(screen.getByText(/^12 people are editing/)).toBeTruthy();
    expect(screen.getByText(`The latest update failed, so these figures are from ${timeOf(READ_AT)}.`)).toBeTruthy();
    expect(screen.queryByText(NOT_AVAILABLE)).toBeNull();
    expect(button.hasAttribute("disabled")).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ load: { ...figures!, editing: 20 }, at: READ_AT + 90_000 })));
    await act(async () => { button.click(); });
    expect(screen.getByText(/^20 people are editing/)).toBeTruthy();
    expect(screen.queryByText(/The latest update failed/)).toBeNull();
    expect(screen.getByText(`Updated at ${timeOf(READ_AT + 90_000)}`)).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("disables Update now only while an update is under way", async () => {
    const figures = await goodReading();
    let release: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })));
    show(<AdminLoad loaderData={{ load: figures, at: READ_AT }} />);
    const button = screen.getByRole("button", { name: "Update now" });
    await act(async () => { button.click(); });
    expect(button.hasAttribute("disabled")).toBe(true);
    await act(async () => { release(Response.json({ load: figures, at: READ_AT + 1000 })); });
    expect(button.hasAttribute("disabled")).toBe(false);
    vi.unstubAllGlobals();
  });

  it("puts the update button on System load only, not in the overview's line", () => {
    show(<LoadLine load={view()} />);
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });
});

describe("the overview", () => {
  it("rereads its load line every minute while its tab is visible, and the page says nothing about it", async () => {
    vi.useFakeTimers();
    const fetched = vi.fn(async () => Response.json({ load: { ...view({ state: "busy", editing: 250 }), hours: [] }, at: 1 }));
    vi.stubGlobal("fetch", fetched);
    try {
      const data = {
        load: { state: "normal", editing: 1, refused24h: 0 }, loadAt: 0, people: 1, sites: 1, joined: 0, changed: 0, instructors: 0,
        courses: 0, studentSites: 0, waiting: 0, telarOrg: "ok", requests: [], activity: [],
      };
      show(<AdminOverview {...({ loaderData: data } as unknown as React.ComponentProps<typeof AdminOverview>)} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
      expect(fetched).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(fetched).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Load: busy")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
      expect(screen.queryByText(/Updated at/)).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("the overview's line", () => {
  it("names the state, the people, and the refusals, and links to the page", () => {
    show(<LoadLine load={view({ state: "refusing", editing: 360 })} />);
    expect(screen.getByText("Load: refusing work")).toBeTruthy();
    expect(screen.getByText("360").parentElement!.textContent).toBe("360 people editing now; tested with about 300");
    expect(screen.getByText("3").parentElement!.textContent).toBe("3 refused in the last 24 hours");
    expect(screen.getByRole("link", { name: "System load" }).getAttribute("href")).toBe("/admin/load");
  });

  it("says the figures are not available when there are none", () => {
    show(<LoadLine load={null} />);
    expect(screen.getByText(NOT_AVAILABLE)).toBeTruthy();
    expect(screen.getByRole("link", { name: "System load" })).toBeTruthy();
  });
});
