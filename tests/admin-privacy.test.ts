/**
 * What the administrator pages send to the browser: every text column of a
 * site, of what belongs to it, and of its author is filled with marked text,
 * every page is loaded and every change made, and no mark may be in the
 * answers beyond the few columns administrators are meant to see. The reason of
 * a suspension is on one page of the area and on no other page of the
 * application.
 *
 * The columns come from the schema and the pages from `app/routes.ts`, so a
 * new one of either is covered without anyone listing it.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RouterContextProvider } from "react-router";
import { is } from "drizzle-orm";
import { SQLiteTable, getTableConfig, type SQLiteColumn } from "drizzle-orm/sqlite-core";

import routeConfig from "../app/routes";
import * as schema from "~/db/schema";
import { createSessionStorage } from "~/lib/session.server";
import { adminMiddleware } from "~/middleware/admin.server";
import { userContext } from "~/middleware/auth.server";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { countD1, type CountedD1 } from "./helpers/d1-calls";

const SECRET = "test-session-secret";
const ADMIN = 1;
const PERSON = 2;
const SITE = 5;
const APPLICATION = 9;

type Table = ReturnType<typeof getTableConfig>;
const tables: Table[] = Object.values(schema).filter((v) => is(v, SQLiteTable)).map((t) => getTableConfig(t as SQLiteTable));

/** The tables that belong to a site: those that lead to `projects` by a reference, and the two with a bare id. */
function siteTables(): Table[] {
  const found = new Set(["projects"]);
  for (let grew = true; grew;) {
    grew = false;
    for (const t of tables) {
      if (found.has(t.name) || t.name === "users") continue;
      const leads = t.columns.some((c) => c.name === "project_id")
        || t.foreignKeys.some((fk) => found.has(getTableConfig(fk.reference().foreignTable).name));
      if (leads) { found.add(t.name); grew = true; }
    }
  }
  // A guard that refuses every row outside a fenced batch, and holds no text.
  found.delete("yjs_write_guard");
  return tables.filter((t) => found.has(t.name));
}

const mark = (table: string, column: string) => `MARK_${table}_${column}`;

/** What administrators see of a site and its author, by the design. */
const SHOWN = new Set([
  mark("project_config", "title"),
  // A site's web address, shown and, once the site is published, linked.
  mark("projects", "github_pages_url"),
  mark("users", "github_login"), mark("users", "github_name"), mark("users", "github_email"),
]);

const REASON = mark("users", "suspension_reason");
/** The one page that shows why an account was suspended, and when. */
const PERSON_PAGE = "/admin/people/:userId";

/** Values a column has to have for its row to be stored or found. */
const NEEDED: Record<string, unknown> = {
  "project_members.role": "convenor",
  "project_members.gh_access": "pending",
  "pending_object_ops.kind": "register",
  "pending_object_ops.state": "prepared",
};

let memory: MemoryD1;
let counted: CountedD1;
let cookie: string;
let ownerCookie: string;

function insert(table: Table, values: Record<string, unknown>) {
  const names = Object.keys(values);
  memory.prepare(`INSERT INTO ${table.name} (${names.map((n) => `"${n}"`).join(",")}) VALUES (${names.map(() => "?").join(",")})`)
    .bind(...Object.values(values)).runNow();
}

/** A row with every text column marked, every reference pointing at this site or person. */
function markedRow(table: Table, over: Record<string, unknown> = {}): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const column of table.columns as SQLiteColumn[]) {
    const key = `${table.name}.${column.name}`;
    if (key in NEEDED) row[column.name] = NEEDED[key];
    else if (column.columnType.startsWith("SQLiteText")) row[column.name] = mark(table.name, column.name);
    else if (column.name === "project_id") row[column.name] = SITE;
    else if (/^(user_id|created_by|last_edited_by|actor_user_id|used_by|actor_id)$/.test(column.name)) row[column.name] = PERSON;
    else if (column.name === "id" || (column.notNull && !column.hasDefault)) row[column.name] = SITE;
  }
  return { ...row, ...over };
}

const FILES = import.meta.glob("../app/routes/*.tsx") as Record<string, () => Promise<Record<string, never>>>;

async function adminPages(): Promise<Array<{ path: string; file: string }>> {
  type Entry = { path?: string; file: string; children?: Entry[] };
  const flat = (entries: Entry[]): Entry[] => entries.flatMap((e) => [e, ...flat(e.children ?? [])]);
  return flat((await routeConfig) as Entry[]).filter((e) => e.path?.startsWith("/admin")).map((e) => ({ path: e.path!, file: e.file }));
}

/** The value of each parameter an administrator page may have in its address. */
const PARAMS: Record<string, string> = { userId: String(PERSON), source: "application", id: String(APPLICATION) };

/** One request as the server handles it: the check first, then the page. Gives everything the answer holds. */
async function send(page: { path: string; file: string }, search = "", form?: Record<string, string>): Promise<string> {
  const params: Record<string, string> = {};
  const address = page.path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    if (!(name in PARAMS)) throw new Error(`give :${name} a value in PARAMS`);
    return (params[name] = PARAMS[name]);
  });
  const request = new Request(`https://compositor.test${address}${search}`, {
    method: form ? "POST" : "GET",
    headers: { Cookie: cookie },
    ...(form ? { body: new URLSearchParams(form) } : {}),
  });
  const context = new RouterContextProvider();
  (context as unknown as { cloudflare: unknown }).cloudflare = {
    env: { DB: counted.db, SESSION_SECRET: SECRET, ENVIRONMENT: "development" },
    ctx: { waitUntil: () => {} },
  };
  await adminMiddleware({ request, context, params } as never, (async () => new Response()) as never);
  const module = (await FILES[`../app/${page.file}`]()) as unknown as Record<string, (args: unknown) => Promise<unknown>>;
  const answer = await module[form ? "action" : "loader"]({ request, context, params });
  if (answer instanceof Response) return JSON.stringify([...answer.headers]) + (await answer.text());
  return JSON.stringify(answer);
}

function marksIn(text: string): string[] {
  return [...new Set(text.match(/MARK_\w+/g) ?? [])].filter((m) => !SHOWN.has(m));
}

async function cookieFor(userId: number): Promise<string> {
  const session = await createSessionStorage(SECRET).getSession();
  session.set("userId", userId);
  session.set("createdAt", new Date().toISOString());
  session.set("expires", new Date(Date.now() + 3600_000).toISOString());
  return (await createSessionStorage(SECRET).commitSession(session)).split(";")[0];
}

async function seed() {
  const users = tables.find((t) => t.name === "users")!;
  insert(users, markedRow(users, { id: ADMIN, github_id: 1, github_login: "admin", admin_since: "2026-01-01T00:00:00.000Z", admin_added_by: null, deleted_at: null, suspended_at: null, suspended_by: null, suspension_reason: null, sessions_from: null }));
  insert(users, markedRow(users, { id: PERSON, github_id: 2, deleted_at: null, admin_since: null, admin_added_by: null, suspended_by: ADMIN }));
  // What the applicant wrote is shown to administrators, so it carries no mark.
  insert(tables.find((t) => t.name === "instructor_applications")!, {
    id: APPLICATION, user_id: PERSON, name: "Ana", email: "ana@example.org", plan: "A course", language: "en",
    status: "waiting", created_at: "2026-12-01T00:00:00.000Z",
  });
  cookie = await cookieFor(ADMIN);
  ownerCookie = await cookieFor(3);

  memory.raw.exec("PRAGMA foreign_keys = OFF");
  for (const table of siteTables()) insert(table, markedRow(table));
  memory.raw.exec("PRAGMA foreign_keys = ON");
}

beforeEach(async () => {
  memory = createMemoryD1();
  counted = countD1(asD1(memory));
  await seed();
});
afterEach(() => memory.close());

/** The site as marked, then as a published site, a course, and a student site, with activity of a known kind. */
const STATES: Array<[string, string]> = [
  ["marked throughout", ""],
  ["a published site", `UPDATE projects SET kind = 'site', github_pages_url = 'https://${mark("projects", "github_pages_url")}', last_published_at = '2026-12-01T00:00:00.000Z';
    UPDATE activity_log SET verb = 'edited', entity_type = 'story', created_at = '2026-12-01T00:00:00.000Z'`],
  ["a course never published", "UPDATE projects SET kind = 'course', last_published_at = NULL; UPDATE users SET course_access = 1 WHERE id = 2"],
  ["an untitled student site", "UPDATE projects SET kind = 'site', parent_project_id = 5; UPDATE project_config SET title = NULL"],
];

describe("the administrator pages", () => {
  it("covers the tables of a site, by the schema", () => {
    expect(siteTables().map((t) => t.name)).toEqual(expect.arrayContaining([
      "projects", "project_config", "stories", "steps", "layers", "objects", "glossary_terms", "project_pages", "project_landing",
      "project_invites", "activity_log", "story_previous_ids", "project_themes",
    ]));
  });

  for (const [name, change] of STATES) {
    it(`fills every text column of a site with MARK and finds MARK on no administrator page: ${name}`, async () => {
      if (change) memory.raw.exec(change);
      for (const page of await adminPages()) {
        const sent = await send(page);
        const shown = page.path === PERSON_PAGE ? [REASON] : [];
        expect({ page: page.path, marks: marksIn(sent) }).toEqual({ page: page.path, marks: shown });
      }
    });
  }

  it("shows the title and the address, so the pages are known to have read the marked site", async () => {
    memory.raw.exec(STATES[1][1]);
    const pages = await adminPages();
    const read = (path: string) => send(pages.find((p) => p.path === path)!);
    expect(await read("/admin/sites")).toContain(mark("project_config", "title"));
    expect(await read("/admin/sites")).toContain(mark("projects", "github_pages_url"));
    expect(await read("/admin/people/:userId")).toContain(mark("project_config", "title"));
    expect(await read("/admin")).toContain(mark("project_config", "title"));
    expect(await read("/admin/people")).toContain(mark("users", "github_name"));
  });

  it("a change of access answers with no mark, applied or not", async () => {
    const page = (await adminPages()).find((p) => p.path === "/admin/people/:userId")!;
    memory.raw.exec("UPDATE users SET course_access = 0");
    for (const intent of ["give_access", "give_access", "remove_access", "remove_access", "make_administrator", "make_administrator", "remove_administrator", "remove_administrator", "suspend_account", "restore_account", "restore_account", "x"]) {
      expect(marksIn(await send(page, "", { intent }))).toEqual([]);
    }
  });

  it("a suspension answers without its reason once it is stored, and gives back only a reason it refused", async () => {
    const page = (await adminPages()).find((p) => p.path === PERSON_PAGE)!;
    await send(page, "", { intent: "restore_account" });
    const long = `MARK_typed_${"x".repeat(500)}`;
    expect(await send(page, "", { intent: "suspend_account", reason: long })).toContain(long);
    for (const again of [1, 2]) {
      expect({ again, marks: marksIn(await send(page, "", { intent: "suspend_account", reason: "MARK_typed" })) }).toEqual({ again, marks: [] });
    }
    const record = (await adminPages()).find((p) => p.path === "/admin/administrators")!;
    expect(await send(record)).not.toContain("MARK_typed");
    expect(await send(page)).toContain("MARK_typed");
  });

  it("no page outside the area gives a colleague the reason, or that there is one", async () => {
    memory.raw.exec(`INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at)
        VALUES (3, 3, 'owner', 'a', 'r', '2999-01-01', '2999-01-01');
      INSERT INTO project_members (project_id, user_id, role) VALUES (${SITE}, 3, 'convenor');
      UPDATE projects SET kind = 'site', user_id = 3, onboarding_completed = 1;
      UPDATE project_members SET contributions = NULL`);
    const times = [mark("users", "suspended_at"), mark("users", "sessions_from")];
    const named: string[] = [];
    const files = Object.keys(FILES).filter((f) => !f.includes("/_admin")).sort();
    for (const file of files) {
      const module = (await FILES[file]()) as unknown as { loader?: (args: unknown) => Promise<unknown> };
      if (!module.loader) continue;
      const context = new RouterContextProvider();
      context.set(userContext, memory.raw.prepare("SELECT * FROM users WHERE id = 3").get() as never);
      (context as unknown as { cloudflare: unknown }).cloudflare = {
        env: { DB: counted.db, SESSION_SECRET: SECRET, ENVIRONMENT: "development" }, ctx: { waitUntil: () => {} },
      };
      const request = new Request("https://compositor.test/x", { headers: { Cookie: ownerCookie } });
      let sent: string;
      try {
        const answer = await module.loader({ request, context, params: { storyId: "1", objectId: "1" } });
        sent = answer instanceof Response ? JSON.stringify([...answer.headers]) + (await answer.text()) : JSON.stringify(answer);
      } catch {
        continue; // Needs GitHub or a row this site has not; the statements below cover it.
      }
      if (sent.includes(mark("users", "github_login"))) named.push(file);
      expect({ file, reason: sent.includes(REASON), at: times.some((time) => sent.includes(time)) }).toEqual({ file, reason: false, at: false });
    }
    // The pages that name the members of a site are among those that answered, and named this one.
    for (const page of ["_app.tsx", "_app.team.tsx"]) expect(named).toContain(`../app/routes/${page}`);
  });

  it("only the area's module, the deletion and the schema name the reason's column", () => {
    const sources = import.meta.glob("../{app,workers}/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const naming = Object.entries(sources).filter(([, text]) => text.includes("suspension_reason")).map(([file]) => file).sort();
    expect(naming).toEqual(["../app/db/schema.ts", "../app/lib/account-tombstone.server.ts", "../app/lib/suspension.server.ts"]);
  });

  it("the address of a site never published is not sent and not found, and is once the site is published", async () => {
    const pages = await adminPages();
    const address = mark("projects", "github_pages_url");
    const sitesPage = pages.find((p) => p.path === "/admin/sites")!;
    const total = async () => (JSON.parse(await send(sitesPage, `?q=${address}`)) as { total: number }).total;
    for (const never of ["NULL", "''"]) {
      memory.raw.exec(`UPDATE projects SET github_pages_url = 'https://${address}', last_published_at = ${never}`);
      for (const page of pages) expect({ page: page.path, sent: (await send(page)).includes(address) }).toEqual({ page: page.path, sent: false });
      expect(await total()).toBe(0);
    }
    memory.raw.exec("UPDATE projects SET last_published_at = '2026-12-01T00:00:00.000Z'");
    expect(await send(sitesPage)).toContain(address);
    expect(await total()).toBe(1);
  });

  it("a search for text the pages do not show finds nothing, so it cannot confirm that text", async () => {
    const page = (await adminPages()).find((p) => p.path === "/admin/sites")!;
    const total = async (q: string) => (JSON.parse(await send(page, `?q=${q}`)) as { total: number }).total;
    expect(await total(mark("project_config", "title"))).toBe(1);
    for (const hidden of [mark("project_config", "story_key"), mark("projects", "github_repo_full_name"), mark("stories", "title"), mark("project_config", "description")]) {
      expect(await total(hidden)).toBe(0);
    }
  });

  it("each page opens in at most 5 round trips", async () => {
    for (const page of (await adminPages()).filter((p) => /^\/admin(\/people.*|\/sites)?$/.test(p.path))) {
      counted.reset();
      await send(page);
      expect({ page: page.path, ok: counted.trips >= 2 && counted.trips <= 5, trips: counted.trips }).toMatchObject({ ok: true });
    }
  });
});
