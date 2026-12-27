/**
 * Lists of row ids inside a D1 statement.
 *
 * @version v1.5.8-beta
 */
import { sql } from "drizzle-orm";

/**
 * Row ids as the parenthesised list of an IN, written into the statement and
 * not bound. D1 takes at most 100 bound values in a statement, and staff hold
 * a membership on every site of their courses; drizzle's D1 batch also cannot
 * send a raw statement that carries bound values. For integers read from D1.
 */
export function idList(ids: readonly number[]) {
  return sql`(${sql.raw(ids.map((id) => String(Math.trunc(Number(id)))).join(", "))})`;
}
