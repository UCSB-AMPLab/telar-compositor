/**
 * The administrators' lists of people and sites, one person, the figures of
 * the overview, and giving and removing instructor access, against the real
 * schema in memory.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { getDb } from "~/lib/db.server";
import { listAdminActions } from "~/lib/admin-record.server";
import { decideApplication } from "~/lib/applications.server";
import {
  accessImpact,
  foldText,
  listPeople,
  listSites,
  readOverview,
  readPerson,
  recentActivity,
} from "~/lib/admin-lists.server";
import { giveInstructorAccess, removeInstructorAccess } from "~/lib/roles.server";

const NOW = new Date("2026-12-29T12:00:00.000Z");
let memory: MemoryD1;
let db: ReturnType<typeof getDb>;

const run = (sql: string, ...values: unknown[]) => memory.prepare(sql).bind(...values).runNow();
const all = <T = Record<string, unknown>>(sql: string) => memory.raw.prepare(sql).all() as T[];

function addUser(id: number, over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id, github_id: 1000 + id, github_login: `user${id}`, github_name: null,
    encrypted_access_token: "a", encrypted_refresh_token: "r",
    access_token_expires_at: "2999-01-01", refresh_token_expires_at: "2999-01-01",
    created_at: "2026-05-01T10:00:00.000Z", ...over,
  };
  const keys = Object.keys(row);
  run(`INSERT INTO users (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, ...Object.values(row));
}

function addSite(id: number, over: Record<string, unknown> & { title?: string | null } = {}) {
  const { title = `Site ${id}`, ...rest } = over;
  const row: Record<string, unknown> = { id, user_id: 1, github_repo_full_name: `owner/repo${id}`, installation_id: 1, ...rest };
  const keys = Object.keys(row);
  run(`INSERT INTO projects (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, ...Object.values(row));
  run("INSERT INTO project_config (project_id, title) VALUES (?, ?)", id, title);
}

const addMember = (site: number, user: number, role = "convenor") =>
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)", site, user, role);
const editedAt = (site: number, user: number, at: string | null) =>
  run("INSERT INTO member_editing_time (project_id, user_id, last_change_at) VALUES (?, ?, ?)", site, user, at);
const counted = (day: string, person: string, site: string, recovered = 0) =>
  run("INSERT INTO stat_days (day, person_ref, site_ref, items_edited, recovered) VALUES (?, ?, ?, 1, ?)", day, person, site, recovered);
const apply = (id: number, user: number, plan = "A plan") =>
  run("INSERT INTO instructor_applications (id, user_id, name, email, plan, language, created_at) VALUES (?, ?, 'N', 'n@example.org', ?, 'en', '2026-12-20T00:00:00.000Z')", id, user, plan);
const events = () => all<{ kind: string; ref: string }>("SELECT kind, ref FROM stat_events ORDER BY id").map((e) => `${e.kind} ${e.ref}`);
const entries = () => all<{ action: string; subject_ref: string }>("SELECT action, subject_ref FROM admin_actions ORDER BY id").map((e) => `${e.action} ${e.subject_ref}`);
const access = (id: number) => all<{ course_access: number }>(`SELECT course_access FROM users WHERE id = ${id}`)[0].course_access;

const people = (over: Partial<Parameters<typeof listPeople>[1]> = {}) => listPeople(db, { q: "", filter: "everyone", now: NOW, ...over });
const sites = (over: Partial<Parameters<typeof listSites>[1]> = {}) => listSites(db, { q: "", filter: "all", ...over });

beforeEach(() => {
  memory = createMemoryD1();
  db = getDb(asD1(memory));
  addUser(1, { admin_since: "2026-01-01T00:00:00.000Z", github_name: "Super" });
});
afterEach(() => memory.close());

describe("listPeople", () => {
  it("last edited is the later of member_editing_time and stat_days, and Never otherwise", async () => {
    for (const id of [2, 3, 4]) addUser(id);
    addSite(1); addSite(2);
    editedAt(1, 2, "2026-12-01T09:00:00.000Z"); editedAt(2, 2, "2026-12-03T09:00:00.000Z"); counted("2026-12-02", "u2", "s1");
    editedAt(1, 3, "2026-12-01T09:00:00.000Z"); counted("2026-12-10", "u3", "s1"); counted("2026-11-10", "u3", "s1");
    const { rows, total } = await people();
    expect(total).toBe(4);
    expect(rows.map((r) => [r.id, r.lastEdited])).toEqual([
      [3, "2026-12-10"], [2, "2026-12-03T09:00:00.000Z"], [4, null], [1, null],
    ]);
  });

  it("deleted accounts are not listed", async () => {
    addUser(2, { deleted_at: "2026-02-01T00:00:00.000Z", github_name: "Gone" });
    expect((await people()).rows.map((r) => r.id)).toEqual([1]);
    expect((await people({ q: "Gone" })).total).toBe(0);
    expect(await readPerson(db, 2)).toBeNull();
    expect(await readPerson(db, 999)).toBeNull();
  });

  it("filters by instructor, administrator, and editing in the last 30 days", async () => {
    addUser(2, { course_access: 1 }); addUser(3, { admin_since: "2026-02-01", admin_added_by: 1 }); addUser(4); addUser(5);
    addSite(1);
    counted("2026-11-30", "u4", "s1"); counted("2026-11-29", "u5", "s1");
    expect((await people({ filter: "instructors" })).rows.map((r) => r.id)).toEqual([2]);
    expect((await people({ filter: "administrators" })).rows.map((r) => [r.id, r.role])).toEqual([[3, "administrator"], [1, "superadmin"]]);
    expect((await people({ filter: "active" })).rows.map((r) => r.id)).toEqual([4]);
  });

  it("search treats % and _ as text and ignores case, accents included", async () => {
    addUser(2, { github_name: "100% María PÉREZ" }); addUser(3, { github_login: "a_b" }); addUser(4, { github_login: "axb" });
    addUser(5, { github_name: "Łukasz" });
    const found = async (q: string) => (await people({ q })).rows.map((r) => r.id);
    expect(await found("%")).toEqual([2]);
    expect(await found("a_b")).toEqual([3]);
    expect(await found("A_B")).toEqual([3]);
    expect(await found("pérez")).toEqual([2]);
    expect(await found("PEREZ")).toEqual([2]);
    expect(await found("Łuk")).toEqual([5]);
    expect(await found("'); --")).toEqual([]);
    // Longer than the 50 bytes D1 allows a LIKE pattern.
    expect(await found("x".repeat(300))).toEqual([]);
  });

  it("search finds letters of other languages by their plain letter and in either case", async () => {
    const names = ["Slavoj Žižek", "Łukasz", "Jose\u0301 Nu\u0301n\u0303ez", "Đorđe Ćirić", "Søren", "Straße", "Ștefan", "Æsa Þórsdóttir", "İpek Işık", "Dvořák Ů", "Őry Ű", "Жанна", "Ὀδυσσεύς"];
    names.forEach((github_name, i) => addUser(i + 2, { github_name }));
    const found = async (q: string) => (await people({ q })).rows.map((r) => r.name);
    for (const [q, name] of [
      ["žižek", 0], ["ZIZEK", 0], ["z\u030Ciz\u030Cek", 0], ["łukasz", 1], ["lukasz", 1], ["josé", 2], ["nunez", 2], ["NÚÑEZ", 2],
      ["đorđe ćirić", 3], ["dorde", 3], ["soren", 4], ["strasse", 5], ["stefan", 6], ["ÞÓRS", 7], ["aesa", 7], ["isik", 8], ["IPEK", 8],
      ["dvorak u", 9], ["ory u", 10], ["жанна", 11], ["ΟΔΥΣΣΕΥΣ", 12],
    ] as const) expect([q, await found(q)]).toEqual([q, [names[name]]]);
  });

  it("search finds more accounts than D1 lets a statement bind, with the count of all of them", async () => {
    for (let id = 2; id <= 160; id += 1) addUser(id, { github_name: "Žofie" });
    const first = await people({ q: "žofie" });
    expect([first.total, first.rows.length]).toEqual([159, 50]);
    expect((await people({ q: "žofie", page: first.next })).rows[0].id).toBe(110);
  });

  it("counts the sites a person belongs to", async () => {
    addUser(2); addSite(1); addSite(2); addMember(1, 2); addMember(2, 2, "collaborator"); addMember(1, 1, "collaborator");
    expect((await people()).rows.map((r) => [r.id, r.sites])).toEqual([[2, 2], [1, 1]]);
  });

  it("gives each person once across pages when a person edits between them, ties and Never included", async () => {
    for (let id = 2; id <= 120; id += 1) addUser(id);
    addSite(1);
    for (let id = 2; id <= 70; id += 1) counted("2026-12-01", `u${id}`, "s1");
    const first = await people();
    expect(first.rows).toHaveLength(50);
    expect(first.total).toBe(120);
    // Someone already shown and someone not yet shown both edit now, and one shown is deleted.
    counted("2026-12-29", "u70", "s1"); counted("2026-12-29", "u3", "s1");
    run("UPDATE users SET deleted_at = '2026-12-29' WHERE id = 21");
    const second = await people({ page: first.next });
    const third = await people({ page: second.next });
    const ids = [...first.rows, ...second.rows, ...third.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Only the one that moved to the top is absent from the later pages.
    const missing = Array.from({ length: 120 }, (_, i) => i + 1).filter((id) => !ids.includes(id));
    expect(missing).toEqual([3]);
    expect(third.next).toBeNull();
    expect((await people()).rows.slice(0, 2).map((r) => r.id)).toEqual([70, 3]);
  });

  it("an address with a page it did not give shows the first page", async () => {
    addUser(2);
    for (const page of ["2", "x_y", "' OR 1=1", ""]) expect((await people({ page })).rows).toHaveLength(2);
  });
});

describe("listSites", () => {
  it("shows kind, people, objects, and dates, newest first", async () => {
    addUser(2); addUser(3, { deleted_at: "2026-01-01" });
    addSite(1); addSite(2, { kind: "course", last_published_at: "2026-10-01T00:00:00.000Z", github_pages_url: "https://a.example/two" });
    addSite(3, { parent_project_id: 2, title: null });
    addMember(1, 1); addMember(1, 2, "collaborator");
    run("INSERT INTO objects (project_id, object_id) VALUES (1, 'a'), (1, 'b')");
    editedAt(3, 2, "2026-12-05T00:00:00.000Z"); counted("2026-12-04", "u2", "s1");
    const { rows, total } = await sites();
    expect(total).toBe(3);
    expect(rows).toEqual([
      { id: 3, title: null, address: null, url: null, kind: "student", owner: null, people: 0, objects: 0, lastEdited: "2026-12-05T00:00:00.000Z", published: false, lastPublished: null },
      { id: 1, title: "Site 1", address: null, url: null, kind: "site", owner: { id: 1, login: "user1" }, people: 2, objects: 2, lastEdited: "2026-12-04", published: false, lastPublished: null },
      { id: 2, title: "Site 2", address: "a.example/two", url: "https://a.example/two", kind: "course", owner: null, people: 0, objects: 0, lastEdited: null, published: true, lastPublished: "2026-10-01T00:00:00.000Z" },
    ]);
  });

  it("names the owner of a site, never a deleted account or another member", async () => {
    addUser(2); addUser(3);
    addSite(1); addMember(1, 2, "collaborator"); addMember(1, 1);
    addSite(2); addMember(2, 3); addMember(2, 2, "collaborator");
    run("UPDATE users SET deleted_at = '2026-12-01' WHERE id = 3");
    expect((await sites()).rows.map((r) => [r.id, r.owner])).toEqual([[2, null], [1, { id: 1, login: "user1" }]]);
  });

  it("a publish recovered from history is not an edit", async () => {
    addSite(1); counted("2026-04-01", "github", "s1", 1);
    expect((await sites()).rows[0].lastEdited).toBeNull();
  });

  it("View site appears only when last_published_at is set", async () => {
    addSite(1, { github_pages_url: "https://a.example/one" });
    addSite(2, { github_pages_url: "https://a.example/two", last_published_at: "2026-10-01T00:00:00.000Z" });
    addSite(3, { github_pages_url: "https://a.example/three", last_published_at: "" });
    expect((await sites()).rows.map((r) => [r.id, r.address, r.url])).toEqual([
      [3, null, null], [2, "a.example/two", "https://a.example/two"], [1, null, null],
    ]);
    expect((await sites({ q: "a.example" })).rows.map((r) => r.id)).toEqual([2]);
  });

  it("never links an address that is not a web address", async () => {
    addSite(1, { github_pages_url: "javascript:alert(1)", last_published_at: "2026-10-01" });
    expect((await sites()).rows[0]).toMatchObject({ url: null, address: null, published: true });
  });

  it("filters courses, student sites, and sites never published, and searches title and address", async () => {
    addSite(1, { title: "Río 50%" }); addSite(2, { kind: "course", last_published_at: "2026-10-01", github_pages_url: "https://Someone.github.io/maps" });
    addSite(3, { parent_project_id: 2 });
    const ids = async (over: Parameters<typeof sites>[0]) => (await sites(over)).rows.map((r) => r.id);
    expect(await ids({ filter: "courses" })).toEqual([2]);
    expect(await ids({ filter: "student" })).toEqual([3]);
    expect(await ids({ filter: "unpublished" })).toEqual([3, 1]);
    expect(await ids({ q: "RÍO" })).toEqual([1]);
    expect(await ids({ q: "%" })).toEqual([1]);
    expect(await ids({ q: "_" })).toEqual([]);
    expect(await ids({ q: "someone.github" })).toEqual([2]);
  });

  it("gives each site once across pages when sites are edited, added, and deleted between them", async () => {
    for (let id = 1; id <= 110; id += 1) addSite(id);
    const first = await sites();
    run("DELETE FROM project_config WHERE project_id = 61"); run("DELETE FROM projects WHERE id = 61");
    addSite(111); editedAt(5, 1, "2026-12-29T00:00:00.000Z");
    const second = await sites({ page: first.next });
    const third = await sites({ page: second.next });
    const ids = [...first.rows, ...second.rows, ...third.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Array.from({ length: 110 }, (_, i) => i + 1).filter((id) => !ids.includes(id))).toEqual([5]);
  });
});

describe("readPerson", () => {
  it("gives the account, its sites with roles, and what administrators changed", async () => {
    addUser(2, { github_name: "Ana", github_email: "ana@example.org", ui_locale: "es" });
    addSite(1, { last_published_at: "2026-10-01T00:00:00.000Z" }); addSite(2);
    addMember(1, 2); addMember(2, 2, "collaborator"); counted("2026-12-04", "u1", "s2");
    apply(7, 2);
    await decideApplication(db, { adminId: 1, id: 7, decision: "approved" });
    await removeInstructorAccess(db, 1, 2);
    addUser(3); await giveInstructorAccess(db, 1, 3);
    const person = await readPerson(db, 2);
    expect(person).toMatchObject({
      id: 2, name: "Ana", login: "user2", email: "ana@example.org", language: "es", instructor: false, role: null,
      joined: "2026-05-01T10:00:00.000Z", lastEdited: null,
    });
    expect(person!.sites).toEqual([
      { id: 2, title: "Site 2", kind: "site", address: null, url: null, published: false, role: "collaborator", lastEdited: "2026-12-04", lastPublished: null },
      { id: 1, title: "Site 1", kind: "site", address: null, url: null, published: true, role: "convenor", lastEdited: null, lastPublished: "2026-10-01T00:00:00.000Z" },
    ]);
    expect(person!.changes.map((c) => c.action)).toEqual(["access_removed", "application_approved"]);
    expect(person!.changes[0].administrator).toEqual({ id: 1, name: "Super", deleted: false });
    expect(person!.moreChanges).toBe(false);
  });

  it("gives the latest 50 changes, and says whether there are more", async () => {
    addUser(2);
    const entry = () => run("INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, created_at) VALUES (1, 'access_given', 'user', '2', '2026-12-01')");
    for (let i = 0; i < 50; i += 1) entry();
    let person = await readPerson(db, 2);
    expect([person!.changes.length, person!.moreChanges]).toEqual([50, false]);
    entry();
    person = await readPerson(db, 2);
    expect([person!.changes.length, person!.moreChanges, person!.changes[0].id]).toEqual([50, true, 51]);
  });
});

describe("the sites of a person", () => {
  it("give the address and link of a site once published, and none for a site that was not", async () => {
    addUser(2);
    addSite(1, { github_pages_url: "https://a.example/one/", last_published_at: "2026-10-01T00:00:00.000Z" });
    addSite(2, { github_pages_url: "https://a.example/draft" });
    addSite(3, { github_pages_url: "javascript:alert(1)", last_published_at: "2026-10-01T00:00:00.000Z" });
    for (const id of [1, 2, 3]) addMember(id, 2);
    const sites = (await readPerson(db, 2))!.sites;
    expect(sites.map((s) => [s.id, s.address, s.url, s.published])).toEqual([
      [3, null, null, true], [2, null, null, false], [1, "a.example/one", "https://a.example/one/", true],
    ]);
  });
});

describe("a search of People by email", () => {
  const found = async (q: string) => (await people({ q })).rows.map((r) => r.login);
  beforeEach(() => {
    addUser(2, { github_email: "Ana@Example.org" });
    addUser(3, { github_name: "Gmail Fan", github_email: "someone@gmail.com" });
    addUser(4, { github_login: "name", github_email: null });
    apply(7, 4);
    run("UPDATE instructor_applications SET email = 'reply@uni.example' WHERE id = 7");
  });

  it("finds the account whose GitHub email is the whole address, in any case and with spaces around it", async () => {
    expect(await found("ana@example.org")).toEqual(["user2"]);
    expect(await found("  ANA@EXAMPLE.ORG ")).toEqual(["user2"]);
  });

  it("finds the account of an application by its reply email", async () => {
    expect(await found("reply@uni.example")).toEqual(["name"]);
  });

  it("finds nobody for part of an address, for a domain, or for another address", async () => {
    expect(await found("gmail.com")).toEqual([]);
    expect(await found("ana@example")).toEqual([]);
    expect(await found("@gmail.com")).toEqual([]);
    expect(await found("nobody@example.org")).toEqual([]);
    expect(await found("@")).toEqual([]);
  });

  it("finds a person by username when the search starts with @", async () => {
    expect(await found("@name")).toEqual(["name"]);
    expect(await found("@NAME")).toEqual(["name"]);
  });

  it("does not find a deleted account, and does not give the email in the row", async () => {
    run("UPDATE users SET deleted_at = '2026-12-01' WHERE id = 2");
    expect(await found("ana@example.org")).toEqual([]);
    expect(JSON.stringify((await people({ q: "someone@gmail.com" })).rows)).not.toContain("gmail");
  });
});

describe("instructor access", () => {
  it("giving access writes the change, its entry, and one event, in one batch", async () => {
    addUser(2);
    expect(await giveInstructorAccess(db, 1, 2)).toBe("ok");
    expect(access(2)).toBe(1);
    expect(entries()).toEqual(["access_given 2"]);
    expect(events()).toEqual(["access_given u2"]);
  });

  it("giving access closes a waiting application", async () => {
    addUser(2); addUser(3); apply(7, 2); apply(8, 3);
    await giveInstructorAccess(db, 1, 2);
    expect(all("SELECT id, status, decided_by FROM instructor_applications ORDER BY id")).toEqual([
      { id: 7, status: "approved", decided_by: 1 }, { id: 8, status: "waiting", decided_by: null },
    ]);
    expect(events()).toEqual(["access_given u2"]);
    expect(entries()).toEqual(["access_given 2"]);
  });

  for (const table of ["users", "admin_actions", "stat_events", "instructor_applications"]) {
    it(`when ${table} refuses its write, giving access changes nothing at all`, async () => {
      addUser(2); apply(7, 2);
      const verb = table === "users" || table === "instructor_applications" ? "UPDATE" : "INSERT";
      memory.raw.exec(`CREATE TRIGGER refuse BEFORE ${verb} ON ${table} BEGIN SELECT RAISE(ABORT, 'refused'); END`);
      await expect(giveInstructorAccess(db, 1, 2)).rejects.toThrow();
      expect(access(2)).toBe(0);
      expect(entries()).toEqual([]);
      expect(events()).toEqual([]);
      expect(all("SELECT status FROM instructor_applications")).toEqual([{ status: "waiting" }]);
    });
  }

  it("a change that does not apply leaves no entry, no event, and the application as it was", async () => {
    addUser(2, { course_access: 1 }); apply(7, 2); addUser(3); addUser(4, { deleted_at: "2026-01-01" }); addUser(5); apply(9, 5);
    expect(await giveInstructorAccess(db, 1, 2)).toBe("already");
    expect(await removeInstructorAccess(db, 1, 3)).toBe("already");
    expect(await giveInstructorAccess(db, 1, 4)).toBe("not_found");
    expect(await removeInstructorAccess(db, 1, 4)).toBe("not_found");
    expect(await giveInstructorAccess(db, 1, 99)).toBe("not_found");
    await expect(giveInstructorAccess(db, 3, 5)).rejects.toThrow("not an administrator");
    await expect(removeInstructorAccess(db, 3, 2)).rejects.toThrow("not an administrator");
    expect([access(2), access(3), access(5)]).toEqual([1, 0, 0]);
    expect(entries()).toEqual([]);
    expect(events()).toEqual([]);
    expect(all("SELECT DISTINCT status FROM instructor_applications")).toEqual([{ status: "waiting" }]);
  });

  it("of two accounts approved at once for one request, one gets access", async () => {
    addUser(2, { admin_since: "2026-02-01", admin_added_by: 1 }); addUser(3); addUser(4); apply(7, 4);
    expect(await Promise.all([giveInstructorAccess(db, 1, 3, "telar:r1"), giveInstructorAccess(db, 2, 4, "telar:r1")])).toEqual(["ok", "taken"]);
    expect([access(3), access(4)]).toEqual([1, 0]);
    expect(all("SELECT administrator_id, action, subject_ref, outcome, request_ref FROM admin_actions")).toEqual([
      { administrator_id: 1, action: "access_given", subject_ref: "3", outcome: "done", request_ref: "telar:r1" },
    ]);
    expect(events()).toEqual(["access_given u3"]);
    expect(all("SELECT status FROM instructor_applications")).toEqual([{ status: "waiting" }]);
  });

  it("a request holds one account at a time, while that account is live and has access", async () => {
    addUser(3); addUser(4); addUser(5, { course_access: 1 });
    const give = (id: number, ref?: string) => giveInstructorAccess(db, 1, id, ref);
    expect(await give(3, "telar:r1")).toBe("ok");
    expect(await give(3, "telar:r1")).toBe("already");
    // One that had access before is not the account of this request either.
    expect(await give(5, "telar:r1")).toBe("taken");
    expect(await give(99, "telar:r1")).toBe("not_found");
    expect(await give(4, "telar:r2")).toBe("ok");
    await removeInstructorAccess(db, 1, 4);
    expect(await give(4, "telar:r1")).toBe("taken");
    await removeInstructorAccess(db, 1, 3);
    expect(await give(4, "telar:r1")).toBe("ok");
    expect(await give(3, "telar:r1")).toBe("taken");
    run("UPDATE users SET deleted_at = '2026-12-01' WHERE id = 4");
    expect(await give(3, "telar:r1")).toBe("ok");
    // Access given on the person's page belongs to no request.
    await removeInstructorAccess(db, 1, 3);
    expect(await give(3)).toBe("ok");
    expect(all("SELECT request_ref FROM admin_actions ORDER BY id DESC LIMIT 1")).toEqual([{ request_ref: null }]);
  });

  it("two administrators at once make one change, one entry, and one event", async () => {
    addUser(2, { admin_since: "2026-02-01", admin_added_by: 1 }); addUser(3);
    expect(await Promise.all([giveInstructorAccess(db, 1, 3), giveInstructorAccess(db, 2, 3)])).toEqual(["ok", "already"]);
    expect(await Promise.all([removeInstructorAccess(db, 1, 3), removeInstructorAccess(db, 2, 3)])).toEqual(["ok", "already"]);
    expect(entries()).toEqual(["access_given 3", "access_removed 3"]);
    expect(events()).toEqual(["access_given u3", "access_removed u3"]);
  });

  it("removing access leaves courses, sites, codes, and memberships unchanged", async () => {
    addUser(2, { course_access: 1 }); addSite(1, { kind: "course" }); addSite(2, { parent_project_id: 1 });
    addMember(1, 2); addMember(2, 1);
    run("INSERT INTO project_invites (project_id, token, conferred_role) VALUES (1, 'CODE', 'collaborator')");
    const tables = ["projects", "project_config", "project_members", "project_invites"];
    const before = tables.map((t) => all(`SELECT * FROM ${t}`));
    expect(await removeInstructorAccess(db, 1, 2)).toBe("ok");
    expect(tables.map((t) => all(`SELECT * FROM ${t}`))).toEqual(before);
    expect(access(2)).toBe(0);
  });

  it("accessImpact names courses with no other staff", async () => {
    addUser(2, { course_access: 1 }); addUser(3); addUser(4, { deleted_at: null }); addUser(5);
    addSite(1, { kind: "course", title: "Alone" }); addSite(2, { kind: "course", title: "Shared" }); addSite(3, { kind: "course", title: "Not theirs" });
    addSite(4, { title: "Own site" }); addSite(5, { kind: "course", title: "A student is not staff" });
    for (const [id, parent] of [[11, 1], [12, 1], [13, 2], [14, 3]]) addSite(id, { parent_project_id: parent });
    addMember(1, 2); addMember(2, 2); addMember(3, 3); addMember(3, 2, "instructor"); addMember(4, 2); addMember(5, 2);
    addMember(2, 3, "instructor"); addMember(5, 5, "collaborator");
    expect(await accessImpact(db, 2)).toEqual({ courses: 3, studentSites: 3, withoutOtherStaff: ["Alone", "A student is not staff"] });
    expect(await accessImpact(db, 5)).toEqual({ courses: 0, studentSites: 0, withoutOtherStaff: [] });
  });

  it("accessImpact does not count a suspended person as other staff", async () => {
    addUser(2, { course_access: 1 }); addUser(3); addSite(1, { kind: "course", title: "Shared" });
    addMember(1, 2); addMember(1, 3, "instructor");
    expect((await accessImpact(db, 2)).withoutOtherStaff).toEqual([]);
    run("UPDATE users SET suspended_at = '2026-12-20' WHERE id = 3");
    expect((await accessImpact(db, 2)).withoutOtherStaff).toEqual(["Shared"]);
  });
});

describe("an approval's event", () => {
  it("is written once when the person had no access", async () => {
    addUser(2); apply(7, 2);
    expect(await decideApplication(db, { adminId: 1, id: 7, decision: "approved" })).toEqual({ ok: true });
    await decideApplication(db, { adminId: 1, id: 7, decision: "approved" });
    expect(events()).toEqual(["access_given u2"]);
    expect(entries()).toEqual(["application_approved 7"]);
  });

  it("is not written when the person had access, when it is declined, or when the decision does not apply", async () => {
    addUser(2, { course_access: 1 }); apply(7, 2); addUser(3); apply(8, 3); addUser(4); apply(9, 4); addUser(5); apply(10, 5);
    expect(await decideApplication(db, { adminId: 1, id: 7, decision: "approved" })).toEqual({ ok: true });
    expect(await decideApplication(db, { adminId: 1, id: 8, decision: "declined", note: "No" })).toEqual({ ok: true });
    run("UPDATE instructor_applications SET status = 'withdrawn' WHERE id = 9");
    await decideApplication(db, { adminId: 1, id: 9, decision: "approved" });
    await expect(decideApplication(db, { adminId: 3, id: 10, decision: "approved" })).rejects.toThrow();
    run("UPDATE users SET deleted_at = '2026-12-01' WHERE id = 5");
    await decideApplication(db, { adminId: 1, id: 10, decision: "approved" });
    expect(events()).toEqual([]);
  });
});

describe("the overview", () => {
  it("counts people, sites, instructors, and courses", async () => {
    addUser(2, { course_access: 1, created_at: "2026-12-10T00:00:00.000Z" }); addUser(3, { deleted_at: "2026-12-11", course_access: 1, created_at: "2026-12-10" });
    addUser(4, { created_at: null });
    addSite(1); addSite(2, { kind: "course" }); addSite(3, { parent_project_id: 2 }); addSite(4);
    counted("2026-12-20", "u2", "s1"); editedAt(3, 2, "2026-12-01T00:00:00.000Z"); editedAt(4, 2, "2026-10-01T00:00:00.000Z"); counted("2026-12-20", "u2", "s2");
    const o = await readOverview(db, NOW);
    expect(o).toEqual({
      people: 3, joined: 1, sites: 3, changed: 2, instructors: 1, courses: 1, studentSites: 1,
    });
  });

  it("recent activity names the site, the person, and the kind, and never the item", async () => {
    addUser(2, { github_name: "Ana" }); addUser(3, { github_name: "Gone", deleted_at: "2026-12-01" }); addSite(1);
    const log = (actor: number | null, verb: string, type: string) =>
      run("INSERT INTO activity_log (project_id, actor_user_id, verb, entity_type, entity_id, entity_label, created_at) VALUES (1, ?, ?, ?, 'secret-id', 'Secret title', '2026-12-20T00:00:00.000Z')", actor, verb, type);
    log(2, "edited", "story"); log(3, "published", "site"); log(null, "synced", "site");
    const rows = await recentActivity(db, 2);
    expect(rows).toEqual([
      { id: 3, site: "Site 1", verb: "synced", entityType: "site", person: null, at: "2026-12-20T00:00:00.000Z" },
      { id: 2, site: "Site 1", verb: "published", entityType: "site", person: { id: 3, name: null, deleted: true }, at: "2026-12-20T00:00:00.000Z" },
    ]);
    expect(JSON.stringify(await recentActivity(db, 10))).not.toMatch(/secret/i);
  });

  it("recent activity lists the settings a person changed on a site in a day once", async () => {
    addUser(2); addUser(3); addSite(1); addSite(2);
    const log = (site: number, actor: number, type: string, day: string) =>
      run("INSERT INTO activity_log (project_id, actor_user_id, verb, entity_type, created_at) VALUES (?, ?, 'edited', ?, ?)", site, actor, type, `${day}T10:00:00.000Z`);
    log(1, 2, "config", "2026-12-19"); log(1, 2, "config", "2026-12-20"); log(1, 2, "story", "2026-12-20"); log(1, 2, "story", "2026-12-20");
    log(1, 2, "config", "2026-12-20"); log(1, 3, "config", "2026-12-20"); log(2, 2, "config", "2026-12-20");
    expect((await recentActivity(db, 10)).map((r) => r.id)).toEqual([7, 6, 5, 4, 3, 1]);
  });
});

describe("listAdminActions for a person", () => {
  it("leaves out an application with the person's number that is someone else's", async () => {
    addUser(2); addUser(3); apply(2, 3);
    await decideApplication(db, { adminId: 1, id: 2, decision: "approved" });
    expect(await listAdminActions(db, { person: 2 })).toEqual([]);
    expect(await listAdminActions(db, { person: 3 })).toHaveLength(1);
  });
});

describe("foldText", () => {
  it("folds a letter written with a separate accent as the same letter", () => {
    expect(foldText("E\u0301")).toBe("e");
  });
});
