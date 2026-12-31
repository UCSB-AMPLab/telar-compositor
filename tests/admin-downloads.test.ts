/**
 * The People and Sites downloads: the cells a spreadsheet would run as
 * formulas, quoting, accents, more rows than one page, the search and the
 * filter, the columns, and who may ask. The routes are called with the real
 * in-memory database.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RouterContextProvider } from "react-router";

import { csvCell, csvFile } from "~/lib/admin-csv";
import { adminContext } from "~/middleware/admin.server";
import { loader as peopleLoader } from "~/routes/_admin.people-csv";
import { loader as sitesLoader } from "~/routes/_admin.sites-csv";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";

let memory: MemoryD1;
const run = (sql: string, ...values: unknown[]) => memory.prepare(sql).bind(...values).runNow();

function addUser(id: number, over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id, github_id: 1000 + id, github_login: `user${id}`, github_name: null, github_email: `private${id}@example.org`,
    encrypted_access_token: "a", encrypted_refresh_token: "r",
    access_token_expires_at: "2999-01-01", refresh_token_expires_at: "2999-01-01",
    created_at: "2026-05-01T10:00:00.000Z", ...over,
  };
  const keys = Object.keys(row);
  run(`INSERT INTO users (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, ...Object.values(row));
}

function addSite(id: number, over: Record<string, unknown> & { title?: string | null } = {}) {
  const { title = `Site ${id}`, ...rest } = over;
  const row: Record<string, unknown> = { id, user_id: 1, github_repo_full_name: `owner/private-repo${id}`, installation_id: 1, ...rest };
  const keys = Object.keys(row);
  run(`INSERT INTO projects (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, ...Object.values(row));
  run("INSERT INTO project_config (project_id, title) VALUES (?, ?)", id, title);
}

const contextFor = (admin: boolean) => {
  const context = new RouterContextProvider();
  (context as unknown as { cloudflare: unknown }).cloudflare = { env: { DB: asD1(memory) } };
  if (admin) context.set(adminContext, { id: 1, admin_since: "2026-01-01T00:00:00Z", deleted_at: null } as never);
  return context;
};
const ask = (loader: unknown, url: string, admin = true) =>
  (loader as (a: never) => Promise<Response>)({ request: new Request(`https://compositor.test${url}`), context: contextFor(admin), params: {} } as never);

/** The body without its byte order mark, split into lines. */
const linesOf = async (response: Response) => {
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  return new TextDecoder().decode(bytes).replace(/\n$/, "").split("\n");
};

beforeEach(() => {
  memory = createMemoryD1();
  addUser(1, { admin_since: "2026-01-01T00:00:00.000Z", github_name: "Super" });
});
afterEach(() => memory.close());

describe("csvCell", () => {
  it("puts an apostrophe before a cell a spreadsheet would run as a formula", () => {
    for (const lead of ["=", "+", "-", "@", "\t", "\r"]) expect(csvCell(`${lead}1+1`).replace(/^"/, "")).toMatch(/^'/);
    expect(csvCell("=HYPERLINK(\"x\")")).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell("a=b")).toBe("a=b");
  });

  it("quotes commas, quotes and line breaks, and writes none for an empty cell", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("one\ntwo")).toBe('"one\ntwo"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(0)).toBe("0");
  });

  it("starts the file with a byte order mark and keeps accents", () => {
    const file = csvFile(["a"], [["Ñandú"]]);
    expect(new TextEncoder().encode(file).slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
    expect(file).toContain("Ñandú");
  });
});

describe("the People download", () => {
  it("has the columns of the list, ISO dates, and no email address", async () => {
    addUser(2, { github_name: "Ana, \"Ñ\"", course_access: 1, created_at: "2026-06-02T08:00:00.000Z" });
    addSite(1, { title: "Uno" }); run("INSERT INTO project_members (project_id, user_id, role) VALUES (1, 2, 'convenor')");
    run("INSERT INTO member_editing_time (project_id, user_id, last_change_at) VALUES (1, 2, '2026-12-01T09:00:00.000Z')");
    const response = await ask(peopleLoader, "/admin/people.csv");
    const text = await response.clone().text();
    expect(text).not.toContain("private");
    expect(text).not.toContain("@example.org");
    expect(await linesOf(response)).toEqual([
      "name,username,access,sites,joined,last_edited,suspended",
      '"Ana, ""Ñ""",user2,instructor,1,2026-06-02,2026-12-01,no',
      "Super,user1,superadmin,0,2026-05-01,,no",
    ]);
  });

  it("answers as a download that nothing keeps", async () => {
    const response = await ask(peopleLoader, "/admin/people.csv");
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="telar-people-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("neutralizes a name that would run as a formula, and the access of an administrator who teaches", async () => {
    addUser(2, { github_name: "=2+5", course_access: 1, admin_since: "2026-02-01T00:00:00.000Z", admin_added_by: 1 });
    addUser(3, { github_name: "@SUM(A1)", suspended_at: "2026-12-01T00:00:00.000Z" });
    const lines = await linesOf(await ask(peopleLoader, "/admin/people.csv"));
    expect(lines).toContain("'=2+5,user2,administrator;instructor,0,2026-05-01,,no");
    expect(lines).toContain("'@SUM(A1),user3,,0,2026-05-01,,yes");
  });

  it("gives every row, in the order of the list, when there are more than a page", async () => {
    for (let id = 2; id <= 1203; id += 1) addUser(id);
    run("INSERT INTO stat_days (day, person_ref, site_ref, items_edited) VALUES ('2026-12-05', 'u7', 's1', 1)");
    const lines = await linesOf(await ask(peopleLoader, "/admin/people.csv"));
    expect(lines).toHaveLength(1 + 1203);
    expect(lines[1]).toMatch(/^,user7,/);
    expect(new Set(lines.slice(1).map((l) => l.split(",")[1])).size).toBe(1203);
  });

  it("stops, and does not read the first page forever, at a last edit that is not a date", async () => {
    for (let id = 2; id <= 502; id += 1) {
      addUser(id);
      run("INSERT INTO stat_days (day, person_ref, site_ref, items_edited, recovered) VALUES ('zzz', ?, 's1', 1, 0)", `u${id}`);
    }
    await expect(ask(peopleLoader, "/admin/people.csv")).rejects.toThrow("not a date");
  });

  it("follows the search and the filter in the address", async () => {
    addUser(2, { github_name: "Zoé", course_access: 1 });
    addUser(3, { github_name: "Zoran" });
    const lines = async (url: string) => (await linesOf(await ask(peopleLoader, url))).slice(1);
    expect(await lines("/admin/people.csv?q=zoe")).toEqual(["Zoé,user2,instructor,0,2026-05-01,,no"]);
    expect(await lines("/admin/people.csv?q=zo&filter=instructors")).toEqual(["Zoé,user2,instructor,0,2026-05-01,,no"]);
    expect(await lines("/admin/people.csv?filter=administrators")).toEqual(["Super,user1,superadmin,0,2026-05-01,,no"]);
    expect(await lines("/admin/people.csv?filter=nonsense")).toHaveLength(3);
  });

  it("finds a person by email without showing it", async () => {
    addUser(2, { github_email: "ana@example.org" });
    const response = await ask(peopleLoader, "/admin/people.csv?q=ANA@example.org");
    expect(await linesOf(response)).toEqual(["name,username,access,sites,joined,last_edited,suspended", ",user2,,0,2026-05-01,,no"]);
  });

  it("answers 404 to anyone who is not an administrator", async () => {
    const got = await ask(peopleLoader, "/admin/people.csv", false).catch((thrown: Response) => thrown);
    expect((got as Response).status).toBe(404);
    expect(await (got as Response).text()).toBe("Not Found");
  });
});

describe("the Sites download", () => {
  it("has the columns of the list, the address of a published site only, and no repository", async () => {
    addUser(2, { github_login: "ana" });
    addSite(1, { title: "Published", github_pages_url: "https://a.example/one/", last_published_at: "2026-10-01T05:00:00.000Z" });
    addSite(2, { title: "Draft", github_pages_url: "https://a.example/draft" });
    run("INSERT INTO project_members (project_id, user_id, role) VALUES (1, 2, 'convenor'), (1, 1, 'collaborator')");
    run("INSERT INTO member_editing_time (project_id, user_id, last_change_at) VALUES (1, 2, '2026-12-01T09:00:00.000Z')");
    const response = await ask(sitesLoader, "/admin/sites.csv");
    const text = await response.clone().text();
    expect(text).not.toContain("draft");
    expect(text).not.toContain("private-repo");
    expect(await linesOf(response)).toEqual([
      "title,address,owner_username,kind,people,objects,last_edited,last_published",
      "Published,a.example/one,ana,site,2,0,2026-12-01,2026-10-01",
      "Draft,,,site,0,0,,",
    ]);
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="telar-sites-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("neutralizes a title that would run as a formula and quotes a title with a comma and accents", async () => {
    addSite(1, { title: "=cmd|' /C calc'!A0" });
    addSite(2, { title: "Año, “nuevo”" });
    const lines = await linesOf(await ask(sitesLoader, "/admin/sites.csv"));
    expect(lines).toContain(`'=cmd|' /C calc'!A0,,,site,0,0,,`);
    expect(lines).toContain(`"Año, “nuevo”",,,site,0,0,,`);
  });

  it("gives every row when there are more than a page, and follows the filter", async () => {
    for (let id = 1; id <= 1203; id += 1) addSite(id, id % 3 === 0 ? { kind: "course" } : {});
    const all = await linesOf(await ask(sitesLoader, "/admin/sites.csv"));
    expect(all).toHaveLength(1 + 1203);
    expect(new Set(all.slice(1).map((l) => l.split(",")[0])).size).toBe(1203);
    const courses = await linesOf(await ask(sitesLoader, "/admin/sites.csv?filter=courses"));
    expect(courses).toHaveLength(1 + 401);
    expect(courses.slice(1).every((l) => l.split(",")[3] === "course")).toBe(true);
    const found = await linesOf(await ask(sitesLoader, "/admin/sites.csv?q=Site 12&filter=unpublished"));
    expect(found.slice(1).every((l) => l.startsWith("Site 12"))).toBe(true);
  });

  it("answers 404 to anyone who is not an administrator", async () => {
    const got = await ask(sitesLoader, "/admin/sites.csv", false).catch((thrown: Response) => thrown);
    expect((got as Response).status).toBe(404);
  });
});
