/**
 * The count of a site's row leaves no timer behind, whichever way it ends.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { siteExists } from "../workers/site-deletion";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const answering = (first: () => Promise<unknown>) =>
  ({ prepare: () => ({ bind: () => ({ first }) }) }) as unknown as D1Database;
const refuse = () => { throw new Error("no statement"); };

describe("siteExists", () => {
  it.each([
    ["prepare throws", { prepare: refuse } as unknown as D1Database],
    ["bind throws", { prepare: () => ({ bind: refuse }) } as unknown as D1Database],
    ["the read fails", answering(async () => refuse())],
  ])("fails with the database's own error, and leaves no timer, when %s", async (_label, db) => {
    await expect(siteExists(db, 7)).rejects.toThrow("no statement");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer when the count is answered", async () => {
    expect(await siteExists(answering(async () => ({ found: 1 })), 7)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
