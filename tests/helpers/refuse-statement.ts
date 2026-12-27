/**
 * A D1 binding that, once armed, refuses the statement a pattern names, `times`
 * times: alone, as a rejected write, or in a batch, as a batch that applied
 * nothing. `ROW_BATCH` names the save's batch of rows by the guard it opens
 * with, which no other statement of a save touches.
 *
 * @version v1.5.8-beta
 */

export const ROW_BATCH = /^INSERT INTO yjs_write_guard/;

export function refuseStatement(pattern: RegExp, times = 1): { wrap: (d1: D1Database) => D1Database; arm: () => void } {
  let left = 0;
  const refused = (sql: string): boolean => {
    if (left === 0 || !pattern.test(sql)) return false;
    left -= 1;
    return true;
  };
  const sqlOf = new WeakMap<object, string>();
  const statement = (inner: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const wrapped = new Proxy(inner, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        if (key === "bind") return (...args: unknown[]) => statement(target.bind(...args), sql);
        return async (...args: unknown[]) => {
          if (key === "run" && refused(sql)) throw new Error("D1_ERROR: write failed");
          return value.apply(target, args);
        };
      },
    });
    sqlOf.set(wrapped, sql);
    inners.set(wrapped, inner);
    return wrapped;
  };
  const inners = new WeakMap<object, D1PreparedStatement>();
  return {
    arm: () => { left = times; },
    wrap: (d1) => ({
      prepare: (sql: string) => statement(d1.prepare(sql), sql),
      batch: async (statements: D1PreparedStatement[]) => {
        if (statements.some((s) => refused(sqlOf.get(s) ?? ""))) throw new Error("D1_ERROR: batch failed");
        return d1.batch(statements.map((s) => inners.get(s)!));
      },
    }) as unknown as D1Database,
  };
}
