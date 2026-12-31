/**
 * The longest note an administrator may attach to a decision, the longest
 * reason for suspending an account, and how either is counted. The page shows
 * the count and the server checks it, so both read it from here, and this
 * module has nothing that only the server can load.
 *
 * A note is counted in code points, as a person counts characters, and a line
 * break is one character: browsers send it as CRLF, and it is stored as a
 * single `\n`.
 *
 * @version v1.6.0-beta
 */

export const NOTE_LIMIT = 2000;

export const SUSPENSION_REASON_LIMIT = 500;

/** The note as it is stored: every kind of line break is one `\n`. */
export function normalizeNote(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** How many characters the note has, once normalized and trimmed as it is stored. */
export function noteChars(text: string): number {
  return Array.from(normalizeNote(text).trim()).length;
}
