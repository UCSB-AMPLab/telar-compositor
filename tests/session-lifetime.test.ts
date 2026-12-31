/**
 * Unit tests for isSessionLifetimeValid — the shared server-side session
 * lifetime guard used by BOTH auth paths (the websocket auth in
 * workers/auth.ts getUserIdFromToken AND the HTTP auth middleware), so a
 * session token's enforceable lifetime is checked consistently everywhere.
 *
 * Rule: reject when past `expires`, reject when `createdAt` is older than the
 * 7-day window (matches the cookie maxAge), and fail closed when a token
 * carries NEITHER field (no enforceable lifetime).
 */

import { describe, it, expect } from "vitest";
import { isSessionCurrent, isSessionLifetimeValid } from "../workers/auth";

const NOW = 1_700_000_000_000; // fixed reference instant
const DAY = 24 * 60 * 60 * 1000;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

describe("isSessionLifetimeValid", () => {
  it("accepts a token with a recent createdAt", () => {
    expect(isSessionLifetimeValid(iso(NOW - DAY), undefined, NOW)).toBe(true);
  });

  it("accepts a token with a future expires", () => {
    expect(isSessionLifetimeValid(undefined, iso(NOW + DAY), NOW)).toBe(true);
  });

  it("rejects a token carrying neither createdAt nor expires (no enforceable lifetime)", () => {
    expect(isSessionLifetimeValid(undefined, undefined, NOW)).toBe(false);
  });

  it("rejects a token whose createdAt is older than 7 days", () => {
    expect(isSessionLifetimeValid(iso(NOW - 8 * DAY), undefined, NOW)).toBe(false);
  });

  it("accepts a createdAt right at the edge (just under 7 days)", () => {
    expect(isSessionLifetimeValid(iso(NOW - 7 * DAY + 1000), undefined, NOW)).toBe(true);
  });

  it("rejects a token whose expires is in the past", () => {
    expect(isSessionLifetimeValid(iso(NOW - DAY), iso(NOW - 1000), NOW)).toBe(false);
  });
});

describe("isSessionCurrent", () => {
  const FROM = iso(NOW);

  it("accepts every session of an account that was never suspended", () => {
    for (const createdAt of [iso(NOW - DAY), undefined, "not a date"]) {
      expect(isSessionCurrent(createdAt, null)).toBe(true);
    }
  });

  it("accepts a session made later than the last suspension, and no other", () => {
    expect(isSessionCurrent(iso(NOW + 1), FROM)).toBe(true);
    expect(isSessionCurrent(iso(NOW), FROM)).toBe(false);
    expect(isSessionCurrent(iso(NOW - 1), FROM)).toBe(false);
  });

  it("refuses a session whose creation time is missing or is not a date", () => {
    for (const createdAt of [undefined, null, "", "not a date", {}, NOW + DAY]) {
      expect(isSessionCurrent(createdAt, FROM)).toBe(false);
    }
  });

  it("refuses every session when the stored time is not a date", () => {
    expect(isSessionCurrent(iso(NOW), "not a date")).toBe(false);
  });
});
