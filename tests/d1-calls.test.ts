/**
 * This suite pins the D1 call counter and the in-memory database's batched
 * reads, which the page and save caps rest on.
 *
 * @version v1.5.8-beta
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { eq, sql } from "drizzle-orm";
import * as schema from "~/db/schema";
import { projects, users } from "~/db/schema";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { countD1, type CountedD1 } from "./helpers/d1-calls";

let memory: MemoryD1;
let counted: CountedD1;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeEach(() => {
  memory = createMemoryD1();
  memory.raw.exec(
    `INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token,
       access_token_expires_at, refresh_token_expires_at) VALUES (7, 70, 'ana', 'e', 'e', 'x', 'x');
     INSERT INTO projects (id, user_id, github_repo_full_name, installation_id) VALUES (3, 7, 'ana/site', 1);`,
  );
  counted = countD1(asD1(memory));
  db = drizzle(counted.db, { schema });
});
afterEach(() => memory.close());

describe("counting", () => {
  it("counts a lone statement as one trip and a batch as one trip of several statements", async () => {
    await db.select({ id: users.id }).from(users);
    expect([counted.trips, counted.statements]).toEqual([1, 1]);
    await db.batch([
      db.select({ id: users.id }).from(users),
      db.select({ id: projects.id }).from(projects),
    ]);
    expect([counted.trips, counted.statements]).toEqual([2, 3]);
    counted.reset();
    expect(counted.trips).toBe(0);
  });
});

describe("batched reads", () => {
  it("answers each SELECT with its rows", async () => {
    const [people, sites] = await db.batch([
      db.select({ id: users.id, login: users.github_login }).from(users),
      db.select({ id: projects.id }).from(projects),
    ]);
    expect(people).toEqual([{ id: 7, login: "ana" }]);
    expect(sites).toEqual([{ id: 3 }]);
  });

  it("refuses a join that returns two columns of one name, and takes it aliased", async () => {
    const join = (owner: any) =>
      db
        .select({ site: projects.id, owner, login: users.github_login })
        .from(projects)
        .innerJoin(users, eq(projects.user_id, users.id));
    await expect(db.batch([join(users.id)])).rejects.toThrow('two columns named "id"');
    const [rows] = await db.batch([join(sql<number>`${users.id}`.as("owner_id"))]);
    expect(rows).toEqual([{ site: 3, owner: 7, login: "ana" }]);
  });
});
