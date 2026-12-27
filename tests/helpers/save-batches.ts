/**
 * Telling a save's read batch from its batch of rows, for a wrapper around a
 * real D1 binding that acts on one of them.
 *
 * A save sends two: the SELECTs of every row it compares against, then its
 * writes under the guard. A statement does not say what it runs, so the wrapper
 * notes each one as it is bound.
 *
 * @version v1.5.8-beta
 */

const reads = new WeakSet<object>();

/** Note `statement` as a read if `sql` is one, and answer it. */
export function noteRead<T extends object>(sql: string, statement: T): T {
  if (/^SELECT /.test(sql)) reads.add(statement);
  return statement;
}

/** Whether every statement of the batch is a read. */
export function isReadBatch(statements: readonly unknown[]): boolean {
  return statements.every((statement) => reads.has(statement as object));
}
