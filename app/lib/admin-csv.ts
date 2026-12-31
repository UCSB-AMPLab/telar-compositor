/**
 * Spreadsheet-safe CSV for the downloads of the administrator area.
 *
 * A cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is run
 * as a formula by spreadsheet programs, and the text of these lists is written
 * by the people they describe, so such a cell gets an apostrophe in front of
 * it. A cell holding a comma, a quote or a line break is quoted, with each
 * quote doubled. The file starts with a byte order mark so that Excel reads it
 * as UTF-8 and shows accents.
 *
 * @version v1.6.0-beta
 */

const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\n\r]/;

export type CsvValue = string | number | null | undefined;

/** One cell. Numbers are written as they are; they cannot start a formula. */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The file: a header row and the rows, one line each, after the byte order mark. */
export function csvFile(header: readonly string[], rows: readonly CsvValue[][]): string {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(","));
  return `\uFEFF${lines.join("\n")}\n`;
}

/** A timestamp or day as its UTC date, `YYYY-MM-DD`, as the pages read it; "" for none, and for a value that is not a date. */
export function isoDay(value: string | null): string {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString().slice(0, 10);
}
