/**
 * The keys the collaboration snapshot gives a row only while a batch is in
 * flight: a renamed row is parked at `~park-<random>`, and a new row whose key
 * another row still holds is inserted at `~new-<uuid>`, each given its own
 * key in the same batch. A batch that fails can leave a page at one, and a
 * page whose document slug is empty keeps the slug D1 holds, so publish
 * reads a page at a parking key as having no slug.
 *
 * @version v1.5.8-beta
 */

export const PARKED_KEY_PREFIX = "~park-";
export const PLACEHOLDER_KEY_PREFIX = "~new-";

/**
 * An SQL condition that holds for exactly the keys `isParkingKey` accepts. D1
 * takes a GLOB pattern of at most 50 bytes, too few to spell out a class for
 * each hex digit, so the shape and the digits are tested apart.
 */
export function parkingKeySql(column: string): string {
  const parkedHex = `substr(${column}, ${PARKED_KEY_PREFIX.length + 1})`;
  const placeholderHex = `replace(substr(${column}, ${PLACEHOLDER_KEY_PREFIX.length + 1}), '-', '')`;
  const allHex = (digits: string, count: number) => `length(${digits}) = ${count} AND ${digits} NOT GLOB '*[^0-9a-f]*'`;
  return (
    `((${column} GLOB '${PARKED_KEY_PREFIX}*' AND ${allHex(parkedHex, 16)}) OR ` +
    `(${column} GLOB '${PLACEHOLDER_KEY_PREFIX}????????-????-????-????-????????????' AND ${allHex(placeholderHex, 32)}))`
  );
}

const PARKED_KEY = /^~park-[0-9a-f]{16}$/;
const PLACEHOLDER_KEY = /^~new-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Whether `key` has the exact shape of a parking or placeholder key. A page
 * imported from a file whose name only begins like one is not one.
 */
export function isParkingKey(key: string): boolean {
  return PARKED_KEY.test(key) || PLACEHOLDER_KEY.test(key);
}
