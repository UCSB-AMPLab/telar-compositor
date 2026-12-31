/**
 * Administrators add and remove each other, and every change leaves an entry
 * in a record that is append-only but for one clearing. The change and its entry are one batch, so one
 * without the other cannot exist.
 *
 * Every case runs against the migration chain in memory.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";
import { eq } from "drizzle-orm";
import { users } from "~/db/schema";
import { getDb } from "~/lib/db.server";
import { adminEntry, addAdministrator, listAdminActions, removeAdministrator } from "~/lib/admin-record.server";

let memory: MemoryD1;
let db: ReturnType<typeof getDb>;

const SUPER = 1;
const ADMIN = 2;
const PLAIN = 3;
const OTHER = 4;
const GONE = 5;

function user(id: number, login: string, extra = "") {
  memory.raw.exec(
    `INSERT INTO users (id, github_id, github_login, github_name, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at) ` +
    `VALUES (${id}, ${id}, '${login}', '${login} name', 'e', 'e', '2099-01-01', '2099-01-01')`);
  if (extra) memory.raw.exec(`UPDATE users SET ${extra} WHERE id = ${id}`);
}
const row = (id: number) => memory.raw.prepare("SELECT admin_since, admin_added_by FROM users WHERE id = ?").get(id) as { admin_since: string | null; admin_added_by: number | null };
const entries = () => memory.raw.prepare("SELECT * FROM admin_actions ORDER BY id").all() as Array<Record<string, unknown>>;

beforeEach(() => {
  memory = createMemoryD1();
  db = getDb(asD1(memory));
  user(SUPER, "super", "admin_since = '2026-01-01'");
  user(ADMIN, "admin", `admin_since = '2026-02-01', admin_added_by = ${SUPER}`);
  user(PLAIN, "plain");
  user(OTHER, "other", `admin_since = '2026-02-02', admin_added_by = ${SUPER}`);
  user(GONE, "gone", "deleted_at = '2026-03-01'");
});
afterEach(() => memory.close());

describe("adding an administrator", () => {
  it("sets the role and writes the entry", async () => {
    expect(await addAdministrator(db, ADMIN, PLAIN)).toBe("ok");
    expect(row(PLAIN).admin_added_by).toBe(ADMIN);
    expect(row(PLAIN).admin_since).not.toBeNull();
    expect(entries()).toMatchObject([{ administrator_id: ADMIN, action: "administrator_added", subject_type: "user", subject_ref: String(PLAIN), outcome: "done" }]);
  });

  it("adding an administrator and its entry are one batch", async () => {
    memory.raw.exec("CREATE TRIGGER refuse_entry BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(ABORT, 'refused'); END");
    await expect(addAdministrator(db, ADMIN, PLAIN)).rejects.toThrow();
    expect(row(PLAIN).admin_since).toBeNull();
    expect(entries()).toEqual([]);
  });

  it("a deleted account cannot be made administrator", async () => {
    expect(await addAdministrator(db, ADMIN, GONE)).toBe("not_found");
    expect(await addAdministrator(db, ADMIN, 999)).toBe("not_found");
    expect(row(GONE).admin_since).toBeNull();
    expect(entries()).toEqual([]);
  });

  it("an administrator already is one: no change, no entry", async () => {
    expect(await addAdministrator(db, ADMIN, OTHER)).toBe("already");
    expect(row(OTHER).admin_added_by).toBe(SUPER);
    expect(entries()).toEqual([]);
  });

  it("two administrators adding the same person at once give one change and one entry", async () => {
    const results = await Promise.all([addAdministrator(db, ADMIN, PLAIN), addAdministrator(db, OTHER, PLAIN)]);
    expect(results.sort()).toEqual(["already", "ok"]);
    expect(entries()).toHaveLength(1);
  });

  it("a person who is not an administrator changes nothing", async () => {
    memory.raw.exec(`INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at) VALUES (6, 6, 'six', 'e', 'e', '2099-01-01', '2099-01-01')`);
    await expect(addAdministrator(db, PLAIN, 6)).rejects.toThrow();
    expect(row(6).admin_since).toBeNull();
    expect(entries()).toEqual([]);
  });
});

describe("removing an administrator", () => {
  it("clears the role and writes the entry", async () => {
    expect(await removeAdministrator(db, SUPER, ADMIN)).toBe("ok");
    expect(row(ADMIN)).toEqual({ admin_since: null, admin_added_by: null });
    expect(entries()).toMatchObject([{ administrator_id: SUPER, action: "administrator_removed", subject_ref: String(ADMIN) }]);
  });

  it("the superadmin cannot be removed", async () => {
    const before = row(SUPER);
    expect(await removeAdministrator(db, ADMIN, SUPER)).toBe("superadmin");
    expect(await removeAdministrator(db, SUPER, SUPER)).toBe("superadmin");
    expect(row(SUPER)).toEqual(before);
    expect(entries()).toEqual([]);
  });

  it("an administrator can remove themselves", async () => {
    expect(await removeAdministrator(db, ADMIN, ADMIN)).toBe("ok");
    expect(row(ADMIN).admin_since).toBeNull();
    expect(entries()).toMatchObject([{ administrator_id: ADMIN, subject_ref: String(ADMIN) }]);
  });

  it("someone who is not an administrator, or no longer exists, leaves no entry", async () => {
    expect(await removeAdministrator(db, ADMIN, PLAIN)).toBe("already");
    expect(await removeAdministrator(db, ADMIN, GONE)).toBe("not_found");
    expect(entries()).toEqual([]);
  });

  it("two administrators removing the same person at once give one change and one entry", async () => {
    const results = await Promise.all([removeAdministrator(db, SUPER, OTHER), removeAdministrator(db, ADMIN, OTHER)]);
    expect(results.sort()).toEqual(["already", "ok"]);
    expect(entries()).toHaveLength(1);
  });

  it("an administrator removed a moment ago can no longer remove anyone", async () => {
    await removeAdministrator(db, SUPER, ADMIN);
    await expect(removeAdministrator(db, ADMIN, OTHER)).rejects.toThrow();
    expect(row(OTHER).admin_since).not.toBeNull();
  });
});

describe("adminEntry in a batch", () => {
  const entry = (extra: object = {}) => adminEntry(db, { adminId: ADMIN, action: "access_given", subjectType: "user", subjectRef: "3", ...extra });

  it("inserts when the statement before it changed a row", async () => {
    await db.batch([db.update(users).set({ ui_locale: "es" }).where(eq(users.id, PLAIN)), entry()] as never);
    expect(entries()).toHaveLength(1);
  });

  it("inserts nothing when the statement before it changed no row", async () => {
    await db.batch([db.update(users).set({ ui_locale: "es" }).where(eq(users.id, 999)), entry()] as never);
    expect(entries()).toEqual([]);
  });

  it("inserts without a change to depend on when asked to", async () => {
    await db.batch([entry({ outcome: "requested", requestRef: "r1", when: "always" })] as never);
    expect(entries()).toMatchObject([{ outcome: "requested", request_ref: "r1" }]);
  });

  it("the record refuses updates and deletes", async () => {
    await db.batch([entry({ when: "always" })] as never);
    expect(() => memory.raw.exec("UPDATE admin_actions SET action = 'x'")).toThrow(/append-only/);
    expect(() => memory.raw.exec("DELETE FROM admin_actions")).toThrow(/append-only/);
  });
});

describe("the one update the record allows", () => {
  const put = (action: string, ref: string | null) =>
    memory.raw
      .prepare("INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, request_ref, created_at) VALUES (?, ?, 'user', ?, 'done', ?, '2026-05-01T00:00:00Z')")
      .run(ADMIN, action, String(PLAIN), ref);

  it("clears the request an access_given entry names, and nothing else changes", () => {
    put("access_given", "telar:abc");
    memory.raw.exec("UPDATE admin_actions SET request_ref = NULL");
    expect(entries()).toMatchObject([{ action: "access_given", request_ref: null, subject_ref: String(PLAIN), created_at: "2026-05-01T00:00:00Z" }]);
  });

  it.each([
    ["any other column, alone", "UPDATE admin_actions SET outcome = 'failed'"],
    ["any other column, with the clearing", "UPDATE admin_actions SET request_ref = NULL, outcome = 'failed'"],
    ["the subject, with the clearing", "UPDATE admin_actions SET request_ref = NULL, subject_ref = '99'"],
    ["the date, with the clearing", "UPDATE admin_actions SET request_ref = NULL, created_at = '2030-01-01'"],
    ["a new value in request_ref", "UPDATE admin_actions SET request_ref = 'telar:other'"],
    ["the action, with the clearing", "UPDATE admin_actions SET request_ref = NULL, action = 'access_removed'"],
  ])("refuses %s", (_name, statement) => {
    put("access_given", "telar:abc");
    expect(() => memory.raw.exec(statement)).toThrow(/append-only/);
    expect(entries()).toMatchObject([{ request_ref: "telar:abc", outcome: "done", action: "access_given" }]);
  });

  it("refuses the clearing on any other action", () => {
    put("access_removed", "r1");
    expect(() => memory.raw.exec("UPDATE admin_actions SET request_ref = NULL")).toThrow(/append-only/);
  });

  it("still refuses a delete after the clearing", () => {
    put("access_given", "telar:abc");
    memory.raw.exec("UPDATE admin_actions SET request_ref = NULL");
    expect(() => memory.raw.exec("DELETE FROM admin_actions")).toThrow(/append-only/);
  });
});

describe("reading the record", () => {
  const put = (extra: object) => db.batch([adminEntry(db, { adminId: ADMIN, action: "showcase_approved", subjectType: "showcase", subjectRef: "s1", when: "always", ...extra })] as never);

  it("requested with no answer reads as unknown", async () => {
    await put({ outcome: "requested", requestRef: "r1" });
    expect(await listAdminActions(db)).toMatchObject([{ outcome: "unknown", requestRef: "r1" }]);
  });

  it("a request and its answer are one line, with the answer's outcome", async () => {
    await put({ outcome: "requested", requestRef: "r1" });
    await put({ outcome: "done", requestRef: "r1" });
    await put({ outcome: "requested", requestRef: "r2" });
    await put({ outcome: "failed", requestRef: "r2" });
    const lines = await listAdminActions(db);
    expect(lines.map((l) => [l.requestRef, l.outcome])).toEqual([["r2", "failed"], ["r1", "done"]]);
  });

  it("entries with a reference and no request are one line each", async () => {
    await put({ action: "access_given", subjectType: "user", subjectRef: "3", requestRef: "telar:r1" });
    await put({ action: "access_given", subjectType: "user", subjectRef: "4", requestRef: "telar:r1" });
    const lines = await listAdminActions(db);
    expect(lines.map((l) => [l.subjectRef, l.outcome, l.requestRef])).toEqual([["4", "done", "telar:r1"], ["3", "done", "telar:r1"]]);
    expect(await listAdminActions(db, { person: PLAIN })).toHaveLength(1);
  });

  it("an entry with no request reference reads as stored", async () => {
    await addAdministrator(db, ADMIN, PLAIN);
    expect(await listAdminActions(db)).toMatchObject([{ action: "administrator_added", outcome: "done" }]);
  });

  it("names the administrator and the person acted on; a deleted account carries no name", async () => {
    await addAdministrator(db, ADMIN, PLAIN);
    let [line] = await listAdminActions(db);
    expect(line.administrator).toEqual({ id: ADMIN, name: "admin name", deleted: false });
    expect(line.subject).toEqual({ id: PLAIN, name: "plain name", deleted: false });
    memory.raw.exec(`UPDATE users SET deleted_at = '2026-04-01', admin_since = NULL WHERE id IN (${PLAIN}, ${ADMIN})`);
    [line] = await listAdminActions(db);
    expect(line.administrator).toEqual({ id: ADMIN, name: null, deleted: true });
    expect(line.subject).toEqual({ id: PLAIN, name: null, deleted: true });
  });

  it("gives no person for a subject that is not one", async () => {
    await put({ outcome: "done" });
    expect((await listAdminActions(db))[0].subject).toBeNull();
  });

  it("filters by subject and pages by id", async () => {
    await put({ subjectRef: "s1" });
    await put({ subjectRef: "s2" });
    await put({ subjectRef: "s1" });
    expect(await listAdminActions(db, { subject: { type: "showcase", ref: "s2" } })).toHaveLength(1);
    const first = await listAdminActions(db, { limit: 2 });
    expect(first).toHaveLength(2);
    const rest = await listAdminActions(db, { before: first[1].id, limit: 2 });
    expect(rest).toHaveLength(1);
  });
});
