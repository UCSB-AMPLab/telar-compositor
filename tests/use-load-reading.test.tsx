// @vitest-environment jsdom

/**
 * The reading of System load that keeps itself current: every 60 seconds while
 * the tab is visible, from `/admin/load.json`, with the last figures kept and
 * marked when a reading fails, and the page loaded again once when the person
 * is signed out.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

import { LOAD_URL, READ_LIMIT_MS, REFRESH_MS, useLoadReading } from "~/hooks/use-load-reading";

type Figures = { state: string; editing: number };
type Reading = { load: Figures | null; at: number };
const figures = (editing: number) => ({
  state: "normal", editing, refused24h: 0, failedPublishes24h: 0, saveMs: null, highestToday: 9,
  hours: [{ from: "Mon 9:00", editing: 3 }],
});

let fetched: ReturnType<typeof vi.fn>;
let reload: ReturnType<typeof vi.fn>;
let last: ReturnType<typeof useLoadReading<Figures>>;
function Probe({ initial }: { initial: Reading }) {
  last = useLoadReading(initial, reload as never);
  return null;
}
const START: Reading = { load: figures(5), at: 1000 };

let visibility: DocumentVisibilityState;
const setVisibility = (next: DocumentVisibilityState) => {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
};
const answer = (body: unknown, init?: ResponseInit) => async () => Response.json(body, init);
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-29T10:00:00Z"));
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  fetched = vi.fn(answer({ load: figures(9), at: 2000 }));
  vi.stubGlobal("fetch", fetched);
  reload = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useLoadReading", () => {
  it("starts from the loader's reading and reads again every 60 seconds, from the address, without following a redirect", async () => {
    render(<Probe initial={START} />);
    expect(last).toMatchObject({ load: figures(5), at: 1000, failed: false, updating: false });
    await tick(REFRESH_MS - 1);
    expect(fetched).not.toHaveBeenCalled();
    await tick(1);
    expect(fetched).toHaveBeenCalledTimes(1);
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe(LOAD_URL);
    expect(init.redirect).toBe("manual");
    expect(last).toMatchObject({ load: figures(9), at: 2000, failed: false });
    await tick(REFRESH_MS);
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("reads nothing while the tab is hidden, or when the page opens hidden", async () => {
    const { unmount } = render(<Probe initial={START} />);
    act(() => setVisibility("hidden"));
    await tick(10 * REFRESH_MS);
    expect(fetched).not.toHaveBeenCalled();
    unmount();
    visibility = "hidden";
    render(<Probe initial={START} />);
    await tick(3 * REFRESH_MS);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("reads at once when the tab becomes visible after more than 60 seconds, and goes on from there", async () => {
    render(<Probe initial={START} />);
    await tick(20_000);
    act(() => setVisibility("hidden"));
    await tick(5 * REFRESH_MS);
    await act(async () => { setVisibility("visible"); });
    expect(fetched).toHaveBeenCalledTimes(1);
    await tick(REFRESH_MS - 1);
    expect(fetched).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("does not read at once when the tab was hidden for less than 60 seconds", async () => {
    render(<Probe initial={START} />);
    await tick(10_000);
    act(() => setVisibility("hidden"));
    await tick(10_000);
    await act(async () => { setVisibility("visible"); });
    expect(fetched).not.toHaveBeenCalled();
  });

  it("keeps the last figures and marks them failed when there is no network, and recovers on the next reading", async () => {
    render(<Probe initial={START} />);
    fetched.mockRejectedValueOnce(new TypeError("offline"));
    await tick(REFRESH_MS);
    expect(last).toMatchObject({ load: figures(5), at: 1000, failed: true, updating: false });
    await tick(REFRESH_MS);
    expect(last).toMatchObject({ load: figures(9), at: 2000, failed: false });
  });

  it("keeps the last figures and marks them failed on a server error", async () => {
    render(<Probe initial={START} />);
    fetched.mockImplementation(answer({ load: figures(99), at: 9 }, { status: 503 }));
    await tick(REFRESH_MS);
    expect(last).toMatchObject({ load: figures(5), failed: true });
  });

  it.each([
    ["text that is not JSON", async () => new Response("<html>", { status: 200 })],
    ["JSON of another shape", answer({ hello: 1 })],
    ["a reading without a time", answer({ load: figures(1) })],
    ["figures without a state", answer({ load: { ...figures(3), state: undefined }, at: 5 })],
    ["a state the page has no words for", answer({ load: { ...figures(3), state: "resting" }, at: 5 })],
    ["figures without the hours of the day", answer({ load: { ...figures(3), hours: undefined }, at: 5 })],
    ["an hour without its count", answer({ load: { ...figures(3), hours: [{ from: "Mon 9:00" }] }, at: 5 })],
    ["figures without the refusals", answer({ load: { ...figures(3), refused24h: undefined }, at: 5 })],
  ])("keeps the last figures and marks them failed on %s", async (_, give) => {
    render(<Probe initial={START} />);
    fetched.mockImplementation(give);
    await tick(REFRESH_MS);
    expect(last).toMatchObject({ load: figures(5), at: 1000, failed: true });
    expect(reload).not.toHaveBeenCalled();
  });

  it("marks the last figures failed when the reading brings none", async () => {
    render(<Probe initial={START} />);
    fetched.mockImplementation(answer({ load: null, at: 3000 }));
    await tick(REFRESH_MS);
    expect(last).toMatchObject({ load: figures(5), at: 1000, failed: true });
  });

  it("gives a reading 10 seconds, then stops it and marks the figures failed", async () => {
    render(<Probe initial={START} />);
    let aborted = false;
    fetched.mockImplementation((_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => { aborted = true; reject(new DOMException("x", "AbortError")); })));
    await tick(REFRESH_MS);
    expect(last.updating).toBe(true);
    await tick(READ_LIMIT_MS - 1);
    expect(aborted).toBe(false);
    await tick(1);
    expect(aborted).toBe(true);
    expect(last).toMatchObject({ load: figures(5), failed: true, updating: false });
  });

  it.each([[401], [403], [404]])("loads the page again, once, on a %i", async (status) => {
    render(<Probe initial={START} />);
    fetched.mockImplementation(async () => new Response("no", { status }));
    await tick(REFRESH_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    await tick(3 * REFRESH_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("loads the page again on a redirect, which a manual fetch gives as an opaque one", async () => {
    render(<Probe initial={START} />);
    fetched.mockImplementation(async () => ({ type: "opaqueredirect", status: 0, ok: false }));
    await tick(REFRESH_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(last.failed).toBe(false);
  });

  it("ignores a reading that arrives after the page is left", async () => {
    const { unmount } = render(<Probe initial={START} />);
    let settle: (r: Response) => void = () => {};
    fetched.mockImplementation(() => new Promise((resolve) => { settle = resolve; }));
    await tick(REFRESH_MS);
    const before = last;
    unmount();
    await act(async () => { settle(new Response("no", { status: 403 })); });
    expect(reload).not.toHaveBeenCalled();
    expect(last).toBe(before);
  });

  it("stops its timer and listener when the page is left", async () => {
    const { unmount } = render(<Probe initial={START} />);
    unmount();
    await tick(5 * REFRESH_MS);
    await act(async () => { setVisibility("hidden"); setVisibility("visible"); });
    expect(fetched).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replaces what it holds when the loader gives a new answer", async () => {
    const { rerender } = render(<Probe initial={START} />);
    fetched.mockRejectedValueOnce(new TypeError("offline"));
    await tick(REFRESH_MS);
    expect(last.failed).toBe(true);
    rerender(<Probe initial={{ load: figures(30), at: 7000 }} />);
    expect(last).toMatchObject({ load: figures(30), at: 7000, failed: false });
    rerender(<Probe initial={{ load: figures(30), at: 7000 }} />);
    expect(last).toMatchObject({ load: figures(30), failed: false });
  });

  it("does not start a second reading while one is under way, and counts a requested one", async () => {
    render(<Probe initial={START} />);
    let settle: (r: Response) => void = () => {};
    fetched.mockImplementation(() => new Promise((resolve) => { settle = resolve; }));
    await act(async () => { last.refresh(); last.refresh(); });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(last.updating).toBe(true);
    await act(async () => { settle(Response.json({ load: figures(8), at: 4000 })); });
    expect(last).toMatchObject({ load: figures(8), updating: false });
    await tick(REFRESH_MS - 1);
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});
