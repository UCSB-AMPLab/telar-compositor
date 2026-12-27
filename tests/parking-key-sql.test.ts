/**
 * The SQL condition for a parking key accepts what `isParkingKey` accepts, and
 * keeps every pattern within the 50 bytes D1 takes.
 *
 * @version v1.5.8-beta
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { isParkingKey, parkingKeySql } from "~/lib/parking-key";

const HEX16 = "0123456789abcdef";
const UUID = "01234567-89ab-cdef-0123-456789abcdef";
const KEYS = [
  "", "about", "~park-", `~park-${HEX16}`, `~park-${HEX16}0`, `~park-${HEX16.slice(1)}`, "~park-0123456789abcdeg",
  `~PARK-${HEX16}`, `~park-${HEX16.toUpperCase()}`, "~new-about", `~new-${UUID}`, `~new-${UUID}0`, `~new-${UUID.toUpperCase()}`,
  "~new-01234567-89ab-cdef-0123-4567-9abcdef", "~new-01234567-89ab-cdef-0123-456789abcdeg", `x~new-${UUID}`, `#~new-${UUID}`,
];

describe("parkingKeySql", () => {
  it.each(KEYS)("agrees with isParkingKey on %j", (key) => {
    const db = new DatabaseSync(":memory:");
    const row = db.prepare(`SELECT ${parkingKeySql("k")} AS hit FROM (SELECT ? AS k)`).get(key) as { hit: number };
    expect(row.hit === 1).toBe(isParkingKey(key));
  });

  it("writes no pattern longer than D1 takes", () => {
    const patterns = [...parkingKeySql("slug").matchAll(/GLOB '([^']*)'/g)].map(([, p]) => p);
    expect(patterns).toHaveLength(4);
    for (const p of patterns) expect(Buffer.byteLength(p)).toBeLessThanOrEqual(50);
  });
});
