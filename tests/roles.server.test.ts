/**
 * What a person is on this deployment: superadmin, administrator, or neither,
 * and what the administrator tables guarantee.
 *
 * The roles are read from the person's `users` row. A deleted account holds no
 * role, and deleting one clears both columns so that a tombstone can never be
 * read as an administrator. The administrator action log refuses to be changed.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";

import * as schema from "~/db/schema";
import { users, admin_actions } from "~/db/schema";
import { isAdministrator, isSuperadmin } from "~/lib/roles.server";
import { tombstoneAccount } from "~/lib/account-tombstone.server";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";

let memory: MemoryD1;
let db: ReturnType<typeof drizzle<typeof schema>>;

const future = () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

let nextUser = 0;
async function seedUser(extra: Partial<typeof users.$inferInsert> = {}): Promise<number> {
  nextUser += 1;
  const rows = await db
    .insert(users)
    .values({
      github_id: 9100 + nextUser,
      github_login: `role${nextUser}`,
      encrypted_access_token: "enc",
      encrypted_refresh_token: "enc",
      access_token_expires_at: future(),
      refresh_token_expires_at: future(),
      ...extra,
    })
    .returning({ id: users.id });
  return rows[0].id;
}

async function rowOf(id: number) {
  return (await db.select().from(users).where(eq(users.id, id)))[0];
}

beforeEach(() => {
  memory = createMemoryD1();
  db = drizzle(asD1(memory), { schema });
});

afterEach(() => {
  memory.close();
});

describe("isAdministrator and isSuperadmin", () => {
  it("a new account is neither", async () => {
    const row = await rowOf(await seedUser());
    expect(row.admin_since).toBeNull();
    expect(row.admin_added_by).toBeNull();
    expect(isAdministrator(row)).toBe(false);
    expect(isSuperadmin(row)).toBe(false);
  });

  it("an administrator added by someone is not the superadmin", async () => {
    const first = await seedUser({ admin_since: "2026-12-01T00:00:00.000Z" });
    const second = await seedUser({ admin_since: "2026-12-02T00:00:00.000Z", admin_added_by: first });
    expect(isAdministrator(await rowOf(second))).toBe(true);
    expect(isSuperadmin(await rowOf(second))).toBe(false);
  });

  it("the administrator nobody added is the superadmin", async () => {
    const row = await rowOf(await seedUser({ admin_since: "2026-12-01T00:00:00.000Z" }));
    expect(isAdministrator(row)).toBe(true);
    expect(isSuperadmin(row)).toBe(true);
  });

  it("a deleted account is neither, even with the columns set", () => {
    const row = { admin_since: "2026-12-01T00:00:00.000Z", admin_added_by: null, deleted_at: "2026-12-20T00:00:00.000Z", suspended_at: null };
    expect(isAdministrator(row)).toBe(false);
    expect(isSuperadmin(row)).toBe(false);
  });

  it("no user is neither", () => {
    expect(isAdministrator(null)).toBe(false);
    expect(isSuperadmin(undefined)).toBe(false);
  });
});

describe("deleting an account", () => {
  it("clears admin_since and admin_added_by", async () => {
    const first = await seedUser({ admin_since: "2026-12-01T00:00:00.000Z" });
    const second = await seedUser({ admin_since: "2026-12-02T00:00:00.000Z", admin_added_by: first });

    await tombstoneAccount(db, second, new Date().toISOString());

    const row = await rowOf(second);
    expect(row.deleted_at).not.toBeNull();
    expect(row.admin_since).toBeNull();
    expect(row.admin_added_by).toBeNull();
    expect(isAdministrator(row)).toBe(false);
  });
});

/** The driver wraps the trigger's message, so the cause is read as well. */
function refusedAsAppendOnly(error: unknown): boolean {
  const cause = (error as { cause?: unknown }).cause;
  return /append-only/.test(`${String(error)} ${String(cause)}`);
}

describe("admin_actions", () => {
  async function seedAction(administrator: number): Promise<number> {
    const rows = await db
      .insert(admin_actions)
      .values({
        administrator_id: administrator,
        action: "grant-course-access",
        subject_type: "user",
        subject_ref: "7",
        created_at: new Date().toISOString(),
      })
      .returning({ id: admin_actions.id });
    return rows[0].id;
  }

  it("accepts an insert, with the outcome defaulting to done", async () => {
    const admin = await seedUser({ admin_since: "2026-12-01T00:00:00.000Z" });
    const id = await seedAction(admin);
    const rows = await db.select().from(admin_actions).where(eq(admin_actions.id, id));
    expect(rows[0].outcome).toBe("done");
  });

  it("refuses UPDATE", async () => {
    const admin = await seedUser({ admin_since: "2026-12-01T00:00:00.000Z" });
    const id = await seedAction(admin);
    await expect(
      db.update(admin_actions).set({ outcome: "failed" }).where(eq(admin_actions.id, id)),
    ).rejects.toSatisfy(refusedAsAppendOnly);
  });

  it("refuses DELETE", async () => {
    const admin = await seedUser({ admin_since: "2026-12-01T00:00:00.000Z" });
    const id = await seedAction(admin);
    await expect(db.delete(admin_actions).where(eq(admin_actions.id, id))).rejects.toSatisfy(
      refusedAsAppendOnly,
    );
  });
});
