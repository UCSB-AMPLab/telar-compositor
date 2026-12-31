/**
 * The administrator area answers 404 to everyone who is not an administrator
 * at this moment, on every address and every verb, through the real route
 * pipeline: React Router's static handler with the route manifest, the route
 * modules' own middleware, loaders and actions, and the in-memory database.
 *
 * The addresses are read from `app/routes.ts`, so a page added under /admin
 * without a check fails here without anyone listing it.
 *
 * @version v1.6.0-beta
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { RouterContextProvider, createStaticHandler } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { index, layout, route } from "@react-router/dev/routes";
import routeConfig from "../app/routes";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { createSessionStorage } from "~/lib/session.server";
import { adminContext, requireAdmin } from "~/middleware/admin.server";

const SECRET = "test-session-secret";
const APP = path.resolve(__dirname, "../app");

type Entry = { id?: string; path?: string; index?: boolean; file: string; children?: Entry[] };
type Flat = { id: string; fullPath: string | null; file: string; parent: Flat | null; path?: string; index?: boolean };

type RouteMatch = { route: { id: string } };

const modules = import.meta.glob("../app/routes/*.tsx") as Record<
  string,
  () => Promise<Record<string, unknown>>
>;

function moduleOf(file: string) {
  const loadModule = modules[`../app/${file}`];
  if (!loadModule) throw new Error(`no module for ${file}`);
  return loadModule();
}

function idOf(file: string): string {
  return file.replace(/\.tsx?$/, "");
}

function flatten(entries: Entry[], parent: Flat | null = null): Flat[] {
  return entries.flatMap((e) => {
    const base = parent?.fullPath ?? "";
    const fullPath = e.path === undefined ? parent?.fullPath ?? null : `${base}/${e.path}`.replace(/\/+/g, "/");
    const flat: Flat = { id: e.id ?? idOf(e.file), fullPath, file: e.file, parent, path: e.path, index: e.index };
    return [flat, ...flatten(e.children ?? [], flat)];
  });
}

async function manifest(): Promise<Flat[]> {
  return flatten((await routeConfig) as Entry[]);
}

/**
 * Pages: entries that own a path (layouts without one do not), and index
 * pages, which own none and answer at their parent's.
 */
function adminPagesIn(flat: Flat[]): Flat[] {
  return flat.filter((f) => (f.path !== undefined || f.index) && f.fullPath?.startsWith("/admin"));
}

async function adminPaths(): Promise<Flat[]> {
  return adminPagesIn(await manifest());
}

/** An address a request can be made to, with any parameter given a value. */
function concrete(p: string): string {
  return p.replace(/:[A-Za-z]+/g, "x");
}

let memory: MemoryD1;
let probeWrites = 0;

async function buildRoutes() {
  const flat = await manifest();
  const byId = new Map<string, Record<string, unknown>>();
  const nodes = new Map<string, Record<string, unknown>>();
  for (const f of flat) {
    const mod = await moduleOf(f.file);
    byId.set(f.id, mod);
    nodes.set(f.id, {
      id: f.id,
      path: f.path?.replace(/^\//, ""),
      index: f.index,
      middleware: mod.middleware,
      loader: mod.loader,
      action: mod.action,
      hasErrorBoundary: false,
      children: f.index ? undefined : [],
    });
  }
  // A page that exists only here: it sits under the real administrator layout
  // and has an action that writes, to show what the layout alone keeps out.
  const layout = flat.find((f) => f.file === "routes/_admin.tsx")!;
  const probe = {
    id: "probe",
    path: "admin/probe",
    hasErrorBoundary: false,
    loader: ({ context }: { context: RouterContextProvider }) => {
      requireAdmin(context);
      return null;
    },
    action: ({ context }: { context: RouterContextProvider }) => {
      requireAdmin(context);
      probeWrites += 1;
      return null;
    },
  };
  const roots: Record<string, unknown>[] = [];
  for (const f of flat) {
    const node = nodes.get(f.id)!;
    if (f.parent) (nodes.get(f.parent.id)!.children as unknown[]).push(node);
    else roots.push(node);
  }
  // `path` in the manifest is absolute; a layout without one is pathless.
  (nodes.get(layout.id)!.children as unknown[]).push(probe);
  return roots;
}

function makeEnv(): Env {
  return { DB: asD1(memory), SESSION_SECRET: SECRET, ENVIRONMENT: "development" } as unknown as Env;
}

function addUser(id: number, over: Record<string, unknown> = {}) {
  const row = {
    github_login: `user${id}`,
    course_access: 0,
    deleted_at: null,
    admin_since: null,
    admin_added_by: null,
    ...over,
  };
  memory
    .prepare(
      `INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token,
        access_token_expires_at, refresh_token_expires_at, course_access, deleted_at, admin_since, admin_added_by)
       VALUES (?, ?, ?, 'a', 'r', '2999-01-01', '2999-01-01', ?, ?, ?, ?)`,
    )
    .bind(id, 1000 + id, row.github_login, row.course_access, row.deleted_at, row.admin_since, row.admin_added_by)
    .runNow();
}

async function cookieFor(userId: number): Promise<string> {
  const storage = createSessionStorage(SECRET);
  const session = await storage.getSession();
  session.set("userId", userId);
  session.set("createdAt", new Date().toISOString());
  session.set("expires", new Date(Date.now() + 3600_000).toISOString());
  return (await storage.commitSession(session)).split(";")[0];
}

type Who = "signed out" | "author" | "instructor" | "removed administrator";

async function cookieForPersona(who: Who): Promise<string | null> {
  if (who === "signed out") return null;
  if (who === "author") {
    addUser(2);
    return cookieFor(2);
  }
  if (who === "instructor") {
    addUser(3, { course_access: 1 });
    return cookieFor(3);
  }
  addUser(4, { admin_since: "2026-01-01T00:00:00Z", admin_added_by: 1 });
  const cookie = await cookieFor(4);
  memory.raw.exec("UPDATE users SET admin_since = NULL WHERE id = 4");
  return cookie;
}

/** What the server answers: a status, and the thrown or returned body. */
async function ask(
  method: "GET" | "POST",
  address: string,
  cookie: string | null,
  opts: { dataRequestFor?: string } = {},
): Promise<{ status: number; body: string; location: string | null }> {
  const handler = createStaticHandler((await buildRoutes()) as never, {
    future: { v8_middleware: true },
  } as never);
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  const request = new Request(`https://compositor.test${address}`, {
    method,
    headers,
    body: method === "POST" ? new URLSearchParams({ intent: "x" }) : undefined,
  });
  const context = new RouterContextProvider();
  (context as unknown as { cloudflare: unknown }).cloudflare = { env: makeEnv() };
  const only = opts.dataRequestFor;
  const filterMatchesToLoad = only
    ? (m: RouteMatch) => m.route.id === only
    : undefined;
  const result = await handler.query(request, {
    requestContext: context,
    filterMatchesToLoad,
    skipLoaderErrorBubbling: true,
    generateMiddlewareResponse: async (query) => {
      const inner = await query(request);
      if (inner instanceof Response) return inner;
      const errors = Object.values(inner.errors ?? {}) as Array<{ status?: number; data?: unknown }>;
      return new Response(
        JSON.stringify({ errors: errors.map((e) => ({ status: e.status, data: e.data })) }),
        { status: inner.statusCode },
      );
    },
  });
  const res = result as Response;
  return { status: res.status, body: await res.text(), location: res.headers.get("Location") };
}

beforeEach(() => {
  memory = createMemoryD1();
  // The superadmin: nobody added them.
  addUser(1, { admin_since: "2026-01-01T00:00:00Z", admin_added_by: null });
  probeWrites = 0;
});
afterEach(() => memory.close());

const WHO: Who[] = ["signed out", "author", "instructor", "removed administrator"];

describe("the administrator area, address by address", () => {
  it("finds the pages from the manifest", async () => {
    const paths = (await adminPaths()).map((p) => p.fullPath);
    expect(paths).toContain("/admin");
  });

  it("finds an index page, which has no path of its own", () => {
    const flat = flatten([
      layout("routes/_admin.tsx", [
        route("/admin", "routes/frame.tsx", [index("routes/front.tsx"), route("more", "routes/more.tsx")]),
      ]),
      layout("routes/_app.tsx", [index("routes/home.tsx")]),
    ] as Entry[]);
    expect(adminPagesIn(flat).map((f) => [f.file, f.fullPath])).toEqual([
      ["routes/frame.tsx", "/admin"],
      ["routes/front.tsx", "/admin"],
      ["routes/more.tsx", "/admin/more"],
    ]);
  });

  for (const who of WHO) {
    it(`answers ${who} with 404 for GET and POST on every address, and on direct data requests`, async () => {
      const cookie = await cookieForPersona(who);
      const pages = await adminPaths();
      const addresses = [...pages.map((p) => ({ address: concrete(p.fullPath!), id: p.id })), { address: "/admin/probe", id: "probe" }];
      for (const { address, id } of addresses) {
        for (const method of ["GET", "POST"] as const) {
          for (const dataRequestFor of [undefined, id]) {
            const got = await ask(method, address, cookie, { dataRequestFor });
            const label = `${who} ${method} ${address}${dataRequestFor ? " (data)" : ""}`;
            expect({ label, status: got.status }).toEqual({ label, status: 404 });
            expect({ label, body: got.body }).toEqual({
              label,
              body: JSON.stringify({ errors: [{ status: 404, data: "Not Found" }] }),
            });
          }
        }
      }
    });
  }

  it("answers an administrator, as a control, with something other than 404", async () => {
    const cookie = await cookieFor(1);
    const got = await ask("GET", "/admin", cookie);
    expect(got.status).toBe(200);
    const direct = await ask("GET", "/admin", cookie, { dataRequestFor: "routes/_admin._index" });
    expect(direct.status).toBe(200);
  });

  it("reads administrator status from the database on each request, not from the session", async () => {
    addUser(5, { admin_since: "2026-01-01T00:00:00Z", admin_added_by: 1 });
    const cookie = await cookieFor(5);
    expect((await ask("GET", "/admin", cookie)).status).toBe(200);
    memory.raw.exec("UPDATE users SET admin_since = NULL WHERE id = 5");
    expect((await ask("GET", "/admin", cookie)).status).toBe(404);
    memory.raw.exec("UPDATE users SET admin_since = '2026-02-01T00:00:00Z' WHERE id = 5");
    expect((await ask("GET", "/admin", cookie)).status).toBe(200);
    memory.raw.exec("UPDATE users SET deleted_at = '2026-03-01T00:00:00Z' WHERE id = 5");
    expect((await ask("GET", "/admin", cookie)).status).toBe(404);
  });

  it("does not answer a cookie signed with another secret", async () => {
    const storage = createSessionStorage("another-secret");
    const session = await storage.getSession();
    session.set("userId", 1);
    session.set("createdAt", new Date().toISOString());
    const cookie = (await storage.commitSession(session)).split(";")[0];
    expect((await ask("GET", "/admin", cookie)).status).toBe(404);
  });

  it("a removed administrator's action changes nothing", async () => {
    const cookie = await cookieForPersona("removed administrator");
    const got = await ask("POST", "/admin/probe", cookie);
    expect(got.status).toBe(404);
    expect(probeWrites).toBe(0);
    const admin = await ask("POST", "/admin/probe", await cookieFor(1));
    expect(admin.status).not.toBe(404);
    expect(probeWrites).toBe(1);
  });

  it("requireAdmin refuses a context the middleware did not set, so an action reached without the layout writes nothing", async () => {
    const context = new RouterContextProvider();
    expect(() => requireAdmin(context)).toThrowError();
    try {
      requireAdmin(context);
    } catch (thrown) {
      expect((thrown as Response).status).toBe(404);
      expect(await (thrown as Response).text()).toBe("Not Found");
    }
    context.set(adminContext, {
      id: 9,
      admin_since: null,
      deleted_at: null,
    } as never);
    expect(() => requireAdmin(context)).toThrowError();
  });
});

describe("every page under /admin carries the check", () => {
  /** The first statement of a named export's body calls requireAdmin. */
  function firstStatementRequiresAdmin(source: string, exportName: string): boolean {
    const file = ts.createSourceFile("m.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const node of file.statements) {
      if (
        ts.isFunctionDeclaration(node) &&
        node.name?.text === exportName &&
        node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
        node.body
      ) {
        const first = node.body.statements[0];
        // Alone, or to keep what it answers: `const me = requireAdmin(context);`
        const call = first === undefined ? undefined
          : ts.isExpressionStatement(first) ? first.expression
          : ts.isVariableStatement(first) ? first.declarationList.declarations[0].initializer
          : undefined;
        return (
          call !== undefined &&
          ts.isCallExpression(call) &&
          ts.isIdentifier(call.expression) &&
          call.expression.text === "requireAdmin"
        );
      }
    }
    return false;
  }

  function exportsName(source: string, name: string): boolean {
    return new RegExp(`export\\s+(async\\s+function|function|const|let)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`).test(source);
  }

  it("the checker accepts a page that calls it first and rejects the ways of not doing so", () => {
    const good = `export async function loader({ context }) { requireAdmin(context); return null; }`;
    expect(firstStatementRequiresAdmin(good, "loader")).toBe(true);
    const kept = `export async function loader({ context }) { const me = requireAdmin(context); return me; }`;
    expect(firstStatementRequiresAdmin(kept, "loader")).toBe(true);
    // Any other form of export is found, and then fails for not being the form above.
    const arrow = `export const action = async () => null;`;
    expect(exportsName(arrow, "action")).toBe(true);
    expect(firstStatementRequiresAdmin(arrow, "action")).toBe(false);
    const listed = `async function action() {}\nexport { action };`;
    expect(exportsName(listed, "action")).toBe(true);
    const late = `export async function loader({ context }) { const x = 1; requireAdmin(context); }`;
    expect(firstStatementRequiresAdmin(late, "loader")).toBe(false);
    const none = `export async function loader() { return null; }`;
    expect(firstStatementRequiresAdmin(none, "loader")).toBe(false);
    const missing = `export default function Page() { return null; }`;
    expect(exportsName(missing, "loader")).toBe(false);
  });

  it("fails when a page under /admin exports no loader", async () => {
    for (const page of await adminPaths()) {
      const source = readFileSync(path.join(APP, page.file), "utf8");
      expect({ file: page.file, hasLoader: exportsName(source, "loader") }).toEqual({
        file: page.file,
        hasLoader: true,
      });
    }
  });

  it("calls requireAdmin first in every loader and action under /admin, the layout's included", async () => {
    const pages = [...(await adminPaths()), (await manifest()).find((f) => f.file === "routes/_admin.tsx")!];
    for (const page of pages) {
      const source = readFileSync(path.join(APP, page.file), "utf8");
      for (const name of ["loader", "action"]) {
        if (!exportsName(source, name)) continue;
        expect({ file: page.file, name, first: firstStatementRequiresAdmin(source, name) }).toEqual({
          file: page.file,
          name,
          first: true,
        });
      }
    }
  });

  it("puts adminMiddleware on the layout every /admin page sits under", async () => {
    for (const page of await adminPaths()) {
      let ancestor: Flat | null = page;
      let found = false;
      while (ancestor) {
        const mod = await moduleOf(ancestor.file);
        const mw = (mod.middleware as unknown[] | undefined) ?? [];
        if (ancestor.file === "routes/_admin.tsx" && mw.length > 0) found = true;
        ancestor = ancestor.parent;
      }
      expect({ page: page.file, found }).toEqual({ page: page.file, found: true });
    }
  });
});

describe("links from Slack", () => {
  it("/r/showcase/x sends a signed-out person to /signin?returnTo=%2Fr%2Fshowcase%2Fx", async () => {
    const got = await ask("GET", "/r/showcase/x", null);
    expect(got.status).toBe(302);
    expect(got.location).toBe("/signin?returnTo=%2Fr%2Fshowcase%2Fx");
  });

  it("/r/showcase/x sends an administrator to /admin/review/showcase/x", async () => {
    const got = await ask("GET", "/r/showcase/x", await cookieFor(1));
    expect(got.status).toBe(302);
    expect(got.location).toBe("/admin/review/showcase/x");
  });

  it("/r/showcase/x sends an author to /start", async () => {
    addUser(2);
    const got = await ask("GET", "/r/showcase/x", await cookieFor(2));
    expect(got.status).toBe(302);
    expect(got.location).toBe("/start");
  });

  it("sends a removed administrator to /start, like any other author", async () => {
    const got = await ask("GET", "/r/application/7", await cookieForPersona("removed administrator"));
    expect(got.location).toBe("/start");
  });

  it("sends each of the three sources, and the load page, the same way", async () => {
    const cookie = await cookieFor(1);
    for (const source of ["application", "telar", "showcase"]) {
      expect((await ask("GET", `/r/${source}/abc-1`, cookie)).location).toBe(`/admin/review/${source}/abc-1`);
      expect((await ask("GET", `/r/${source}/abc-1`, null)).location).toBe(
        `/signin?returnTo=${encodeURIComponent(`/r/${source}/abc-1`)}`,
      );
    }
    expect((await ask("GET", "/r/load", cookie)).location).toBe("/admin/load");
    expect((await ask("GET", "/r/load", null)).location).toBe("/signin?returnTo=%2Fr%2Fload");
  });

  it("answers an unknown source, or an id that is not a plain token, with 404 to everyone", async () => {
    const cookie = await cookieFor(1);
    for (const address of ["/r/other/1", "/r/showcase/a%2F..%2Fb", "/r/showcase/a%20b", `/r/showcase/${"x".repeat(65)}`]) {
      for (const c of [cookie, null]) {
        expect({ address, status: (await ask("GET", address, c)).status }).toEqual({ address, status: 404 });
      }
    }
  });

  it("a stale cookie for a deleted account is treated as signed out", async () => {
    addUser(6, { deleted_at: "2026-01-01T00:00:00Z" });
    const got = await ask("GET", "/r/showcase/x", await cookieFor(6));
    expect(got.location).toBe("/signin?returnTo=%2Fr%2Fshowcase%2Fx");
  });
});
