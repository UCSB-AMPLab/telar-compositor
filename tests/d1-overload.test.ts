/**
 * How the database's overload error is recognized, whichever layer wrapped it.
 *
 * @version v1.6.0-beta
 */

import { describe, expect, it } from "vitest";
import { isD1Overload } from "~/lib/d1-overload";

const TEXT = "D1_ERROR: D1 DB is overloaded. Requests queued for too long.";

describe("isD1Overload", () => {
  it("recognizes the message, alone or inside a longer one", () => {
    expect(isD1Overload(new Error("D1 DB is overloaded"))).toBe(true);
    expect(isD1Overload(new Error(TEXT))).toBe(true);
    expect(isD1Overload(TEXT)).toBe(true);
    expect(isD1Overload({ message: TEXT })).toBe(true);
  });

  it("recognizes it anywhere in the chain of causes", () => {
    const query = new Error("Failed query: select 1", { cause: new Error(TEXT) });
    expect(isD1Overload(query)).toBe(true);
    expect(isD1Overload(new Error("outer", { cause: query }))).toBe(true);
  });

  it("says no to everything else, and ends on a chain that loops", () => {
    const loop = new Error("a") as Error & { cause?: unknown };
    loop.cause = new Error("b", { cause: loop });
    for (const other of [
      new Error("D1_ERROR: UNIQUE constraint failed"), new Response("no", { status: 503 }), null, undefined, 7, {}, loop,
    ]) expect(isD1Overload(other)).toBe(false);
  });
});
