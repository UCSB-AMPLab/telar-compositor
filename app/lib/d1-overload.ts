/**
 * The one place that recognizes the main database's overload error, for the
 * Worker and the collaboration object.
 *
 * D1 has no code for it, only the message, and the layers in between wrap it:
 * Drizzle's error names the query and carries D1's as its cause.
 *
 * @version v1.6.0-beta
 */

/** The text the error is known by, for an error that must hold nothing else of it. */
export const OVERLOADED = "D1 DB is overloaded";

/** Whether `err`, or anything in its chain of causes, is the overload error. */
export function isD1Overload(err: unknown): boolean {
  const seen = new Set<unknown>();
  let current = err;
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current);
    if (typeof current === "string") return current.includes(OVERLOADED);
    if (typeof current !== "object") return false;
    const { message, cause } = current as { message?: unknown; cause?: unknown };
    if (typeof message === "string" && message.includes(OVERLOADED)) return true;
    current = cause;
  }
  return false;
}
