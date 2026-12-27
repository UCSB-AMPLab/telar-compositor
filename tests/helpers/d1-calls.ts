/**
 * Counts what a piece of code asks of D1: round trips, and the statements they
 * carry.
 *
 * D1 runs one database on one thread, and refuses work once too much is asked
 * of it at a time. A statement sent alone is one round trip, and a batch is one
 * round trip however many statements it holds, so both numbers are kept. The
 * tests that cap a page opening or a save read them from here.
 *
 * @version v1.5.8-beta
 */

const TERMINAL = new Set(["all", "raw", "first", "run"]);

export interface D1Call {
  /** The SQL of each statement the round trip carried. */
  statements: string[];
}

export interface CountedD1 {
  db: D1Database;
  calls: D1Call[];
  readonly trips: number;
  readonly statements: number;
  reset(): void;
}

/** `d1` with every round trip through it recorded in order. */
export function countD1(d1: D1Database): CountedD1 {
  const calls: D1Call[] = [];
  const sent = new WeakMap<object, { statement: object; sql: string }>();

  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        if (key === "bind") {
          return (...params: unknown[]) => wrap(target.bind(...params), sql);
        }
        return (...args: unknown[]) => {
          if (TERMINAL.has(String(key))) calls.push({ statements: [sql] });
          return value.apply(target, args);
        };
      },
    });
    sent.set(proxy, { statement, sql });
    return proxy;
  };

  const db = new Proxy(d1, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => wrap(target.prepare(sql), sql);
      if (key === "batch") {
        return (statements: D1PreparedStatement[]) => {
          const inner = statements.map((s) => sent.get(s)!);
          calls.push({ statements: inner.map((s) => s.sql) });
          return target.batch(inner.map((s) => s.statement as D1PreparedStatement));
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  return {
    db,
    calls,
    get trips() {
      return calls.length;
    },
    get statements() {
      return calls.reduce((n, call) => n + call.statements.length, 0);
    },
    reset: () => void calls.splice(0),
  };
}
