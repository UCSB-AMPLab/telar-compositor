/**
 * Notices to the team: what is posted, and that no failure reaches the caller
 * or puts the webhook's address in a log.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { postNotice } from "~/lib/slack.server";

const ADDRESS = "https://hooks.example/services/secret-part";
const fetchMock = vi.fn<typeof fetch>();
let logged: string[];

beforeEach(() => {
  logged = [];
  vi.stubGlobal("fetch", fetchMock);
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logged.push(args.map((a) => (a instanceof Error ? `${a.stack}` : String(a))).join(" "));
    });
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe("postNotice", () => {
  it("posts the text and answers true", async () => {
    fetchMock.mockResolvedValue(new Response("ok"));
    expect(await postNotice({ SLACK_WEBHOOK_URL: ADDRESS }, "Hello")).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ADDRESS);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ text: "Hello" });
  });

  it("sends nothing and answers false without an address", async () => {
    expect(await postNotice({}, "Hello")).toBe(false);
    expect(await postNotice({ SLACK_WEBHOOK_URL: "" }, "Hello")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers false when Slack refuses, and never logs the address", async () => {
    fetchMock.mockResolvedValue(new Response("no_service", { status: 404 }));
    expect(await postNotice({ SLACK_WEBHOOK_URL: ADDRESS }, "Hello")).toBe(false);
    expect(logged.join("\n")).toContain("404");
    expect(logged.join("\n")).not.toContain("secret-part");
  });

  it("answers false when the request fails, and never logs the address", async () => {
    fetchMock.mockRejectedValue(new TypeError(`Invalid URL: ${ADDRESS}`));
    expect(await postNotice({ SLACK_WEBHOOK_URL: ADDRESS }, "Hello")).toBe(false);
    expect(logged).toHaveLength(1);
    expect(logged.join("\n")).not.toContain("secret-part");
  });

  it("gives up after 10 seconds", async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    fetchMock.mockImplementation((_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
    );
    const answer = postNotice({ SLACK_WEBHOOK_URL: ADDRESS }, "Hello");
    limit.abort(new DOMException("too slow", "TimeoutError"));
    expect(await answer).toBe(false);
    expect(timeout).toHaveBeenCalledWith(10_000);
  });
});
