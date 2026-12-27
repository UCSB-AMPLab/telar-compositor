/**
 * How much a piece of code reads from D1: the size of the rows it is answered
 * with, as the JSON they travel as.
 *
 * @version v1.5.8-beta
 */

export interface ReadSize {
  wrap: (d1: D1Database) => D1Database;
  /** Bytes answered since the last `reset`. */
  bytes(): number;
  reset(): void;
}

export function measureReads(): ReadSize {
  let total = 0;
  const count = (rows: unknown): void => { total += new TextEncoder().encode(JSON.stringify(rows ?? null)).length; };
  const inner = new WeakMap<object, D1PreparedStatement>();
  const statement = (target: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = new Proxy(target, {
      get(held, key) {
        const value = Reflect.get(held, key);
        if (typeof value !== "function") return value;
        if (key === "bind") return (...args: unknown[]) => statement(held.bind(...args));
        return async (...args: unknown[]) => {
          const answer = await value.apply(held, args);
          if (key === "first" || key === "raw") count(answer);
          if (key === "all") count((answer as D1Result).results);
          return answer;
        };
      },
    });
    inner.set(wrapped, target);
    return wrapped;
  };
  return {
    bytes: () => total,
    reset: () => { total = 0; },
    wrap: (d1) => ({
      prepare: (sql: string) => statement(d1.prepare(sql)),
      batch: async (statements: D1PreparedStatement[]) => {
        const answers = await d1.batch(statements.map((s) => inner.get(s)!));
        for (const { results } of answers) if (results.length > 0) count(results);
        return answers;
      },
    }) as unknown as D1Database,
  };
}
