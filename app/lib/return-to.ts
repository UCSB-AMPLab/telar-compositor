/**
 * This module decides where a person may be sent after signing in. The
 * destination travels in the address of the sign-in page, so anyone can write
 * one: only a path on this site is accepted.
 *
 * @version v1.6.0-beta
 */

/** Browsers read `\` as `/` and drop tabs and line breaks, so `/\host` and `/<tab>/host` both mean `//host`. */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\\\u0000-\u001f\u007f]|\/\//;

/** Any origin will do: it is compared with itself. */
const HERE = "https://site.invalid";

/**
 * The destination as a path on this site, or null when it is anything else.
 * The decoded form is held to the same rule, in case a later redirect decodes
 * the path before it is sent.
 */
export function safeReturnTo(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/")) return null;
  try {
    if (UNSAFE.test(value) || UNSAFE.test(decodeURIComponent(value))) return null;
    const url = new URL(value, HERE);
    return url.origin === HERE ? url.pathname + url.search + url.hash : null;
  } catch {
    return null; // Not an address, or not decodable.
  }
}
