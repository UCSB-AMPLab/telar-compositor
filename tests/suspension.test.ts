/**
 * A suspended account is refused at every place that recognizes a person, and
 * nothing else about it changes: the suspension and its record, each way in,
 * and the way back once an administrator restores the account.
 *
 * Every case runs against the migration chain in memory, with real session
 * cookies. The live editing connection has its own cases, on the real object,
 * in tests/workers/membership-recheck.test.ts, and the reset route in
 * tests/ws-reset-auth.test.ts.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterContextProvider } from "react-router";
import { eq } from "drizzle-orm";
import { users } from "~/db/schema";
import { tombstoneAccount } from "~/lib/account-tombstone.server";
import { addAdministrator, listAdminActions, removeAdministrator } from "~/lib/admin-record.server";
import { maybeRefreshToken } from "~/lib/auth.server";
import { encrypt } from "~/lib/crypto.server";
import { readPerson } from "~/lib/admin-lists.server";
import { getDb } from "~/lib/db.server";
import { giveInstructorAccess, isAdministrator, isSuperadmin } from "~/lib/roles.server";
import { createSessionStorage, createStateCookieStorage } from "~/lib/session.server";
import { closeConnections, restoreAccount, suspendAccount } from "~/lib/suspension.server";
import { adminMiddleware } from "~/middleware/admin.server";
import { authMiddleware, readSession, readSignedInUser } from "~/middleware/auth.server";
import { loader as callbackLoader } from "~/routes/_auth.callback";
import { action as inviteAction, loader as inviteLoader } from "~/routes/_auth.invite.$token";
import { loader as signinLoader } from "~/routes/_auth.signin";
import { action as localeAction } from "~/routes/api.locale";
import { action as releaseAckAction } from "~/routes/api.release-ack";
import { action as welcomeAckAction } from "~/routes/api.welcome-ack";
import { loader as requestLinkLoader } from "~/routes/request-link";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";

const SECRET = "test-session-secret";
const KEY = "0".repeat(64);
const SUSPENDED = "/signin?reason=suspended";
const REASON = "Stolen account, reported by its owner";
const SUPER = 1;
const ADMIN = 2;
const PERSON = 3;
const OWNER = 4;
const GONE = 5;
const SITE = 7;
const INVITED = 8;

let memory: MemoryD1;
let db: ReturnType<typeof getDb>;
const exec = (sql: string) => memory.raw.exec(sql);
const value = (sql: string) => Object.values(memory.raw.prepare(sql).get() as Record<string, unknown>)[0];
const held = (id: number) =>
  ({ ...(memory.raw.prepare("SELECT suspended_at, suspended_by, suspension_reason FROM users WHERE id = ?").get(id) as Record<string, unknown>) });
const entries = () => memory.raw.prepare("SELECT * FROM admin_actions ORDER BY id").all() as Array<Record<string, unknown>>;
const NONE = { suspended_at: null, suspended_by: null, suspension_reason: null };

function addUser(id: number, more = "") {
  exec(`INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at)
    VALUES (${id}, ${1000 + id}, 'user${id}', 'a', 'r', '2999-01-01', '2999-01-01')`);
  if (more) exec(`UPDATE users SET ${more} WHERE id = ${id}`);
}
const suspendByHand = (id = PERSON) =>
  exec(`UPDATE users SET suspended_at = '2026-12-20T00:00:00.000Z', sessions_from = '2026-12-20T00:00:00.000Z', suspended_by = ${ADMIN}, suspension_reason = 'x' WHERE id = ${id}`);

/** Every request sent to a site's live document, and what it answers. */
let evictions: string[];
let documentAnswers: (name: string) => Response;

function env(over: Record<string, unknown> = {}): Env {
  return {
    DB: asD1(memory),
    SESSION_SECRET: SECRET,
    ENCRYPTION_KEY: KEY,
    GITHUB_CLIENT_ID: "id",
    GITHUB_CLIENT_SECRET: "secret",
    ENVIRONMENT: "staging",
    COLLABORATION: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          evictions.push(`${name} ${request.method} ${url.pathname}${url.search}`);
          return documentAnswers(name);
        },
      }),
    },
    ...over,
  } as unknown as Env;
}

/** What a session cookie says of its own times; a new one is made now. */
type Times = { createdAt?: string; expires?: string };

async function cookieFor(userId: number, times: Times = { createdAt: new Date().toISOString() }): Promise<string> {
  const storage = createSessionStorage(SECRET);
  const session = await storage.getSession();
  session.set("userId", userId);
  for (const [key, time] of Object.entries(times)) session.set(key, time);
  return (await storage.commitSession(session)).split(";")[0];
}

function args(request: Request, params: Record<string, string> = {}, over: Record<string, unknown> = {}) {
  const context = new RouterContextProvider();
  (context as unknown as { cloudflare: unknown }).cloudflare = { env: env(over), ctx: { waitUntil: () => {} } };
  return { request, context, params } as never;
}

async function requestAs(userId: number | null, path: string, form?: Record<string, string>, times?: Times): Promise<Request> {
  return new Request(`https://compositor.test${path}`, {
    method: form ? "POST" : "GET",
    headers: userId === null ? {} : { Cookie: await cookieFor(userId, times) },
    ...(form ? { body: new URLSearchParams(form) } : {}),
  });
}

/** What a route answers, whether it returns the response or throws it. */
async function answer(run: () => unknown): Promise<Response> {
  let got: unknown;
  try {
    got = await run();
  } catch (thrown) {
    got = thrown;
  }
  if (!(got instanceof Response)) throw new Error(`no response: ${JSON.stringify(got)}`);
  return got;
}

const clearsCookie = (response: Response, name: string) =>
  response.headers.getSetCookie().some((c) => c.startsWith(`${name}=`) && /Max-Age=0|Expires=Thu, 01 Jan 1970/.test(c));

beforeEach(() => {
  memory = createMemoryD1();
  db = getDb(asD1(memory));
  evictions = [];
  documentAnswers = () => new Response("OK");
  addUser(SUPER, "admin_since = '2026-01-01'");
  addUser(ADMIN, `admin_since = '2026-02-01', admin_added_by = ${SUPER}`);
  addUser(PERSON, "github_name = 'Ana', course_access = 1");
  addUser(OWNER);
  addUser(GONE, "deleted_at = '2026-03-01'");
  for (const site of [SITE, INVITED]) {
    exec(`INSERT INTO projects (id, user_id, github_repo_full_name, installation_id) VALUES (${site}, ${OWNER}, 'o/r${site}', 1);
      INSERT INTO project_members (project_id, user_id, role) VALUES (${site}, ${OWNER}, 'convenor')`);
  }
  exec(`INSERT INTO project_members (project_id, user_id, role) VALUES (${SITE}, ${PERSON}, 'collaborator')`);
});
afterEach(() => {
  memory.close();
  vi.restoreAllMocks();
});

describe("suspending an account", () => {
  it("sets the three columns and writes one entry, without the reason", async () => {
    expect(await suspendAccount(db, ADMIN, PERSON, `  ${REASON}\r\nsecond line \n`)).toBe("ok");
    expect(held(PERSON)).toEqual({ suspended_at: expect.any(String), suspended_by: ADMIN, suspension_reason: `${REASON}\nsecond line` });
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({ administrator_id: ADMIN, action: "account_suspended", subject_type: "user", subject_ref: String(PERSON), outcome: "done", request_ref: null });
    expect(JSON.stringify(entries())).not.toContain(REASON);
  });

  it("refuses every session made until then, and a restore and a second suspension move that time", async () => {
    const from = () => value(`SELECT sessions_from FROM users WHERE id = ${PERSON}`);
    expect(from()).toBeNull();
    await suspendAccount(db, ADMIN, PERSON, REASON);
    const first = held(PERSON).suspended_at;
    expect(from()).toBe(first);
    // One recorded by hand names no time for the sessions.
    exec(`UPDATE users SET sessions_from = NULL WHERE id = ${PERSON}`);
    await restoreAccount(db, ADMIN, PERSON);
    expect(String(from()) >= String(first) && from() !== null).toBe(true);
    exec(`UPDATE users SET sessions_from = '2026-01-01T00:00:00.000Z' WHERE id = ${PERSON}`);
    await suspendAccount(db, ADMIN, PERSON, REASON);
    expect(from()).toBe(held(PERSON).suspended_at);
  });

  it("changes nothing else about the person", async () => {
    const rest = () => JSON.stringify([
      memory.raw.prepare("SELECT * FROM project_members ORDER BY id").all(),
      memory.raw.prepare("SELECT * FROM projects ORDER BY id").all(),
      memory.raw.prepare("SELECT github_id, github_login, course_access, encrypted_access_token, created_at FROM users ORDER BY id").all(),
    ]);
    const before = rest();
    await suspendAccount(db, ADMIN, PERSON, REASON);
    expect(rest()).toBe(before);
  });

  it("requires a reason of 1 to 500 characters", async () => {
    for (const nothing of ["", "   ", "\r\n\t "]) expect(await suspendAccount(db, ADMIN, PERSON, nothing)).toBe("reason_required");
    expect(await suspendAccount(db, ADMIN, PERSON, "x".repeat(501))).toBe("reason_too_long");
    expect(held(PERSON)).toEqual(NONE);
    expect(entries()).toEqual([]);
    // A line break arrives as two characters and is one; so is a character outside the first plane.
    expect(await suspendAccount(db, ADMIN, PERSON, `${"x".repeat(498)}\r\n\u{1F512}`)).toBe("ok");
  });

  it("refuses an administrator, the superadmin, and the person acting", async () => {
    for (const id of [SUPER, ADMIN]) {
      expect(await suspendAccount(db, ADMIN, id, REASON)).toBe("administrator");
      expect(held(id)).toEqual(NONE);
    }
    expect(entries()).toEqual([]);
    await removeAdministrator(db, SUPER, ADMIN);
    expect(await suspendAccount(db, SUPER, ADMIN, REASON)).toBe("ok");
  });

  it("refuses a deleted account and one that never was", async () => {
    expect(await suspendAccount(db, ADMIN, GONE, REASON)).toBe("not_found");
    expect(await suspendAccount(db, ADMIN, 999, REASON)).toBe("not_found");
    expect(held(GONE)).toEqual(NONE);
    expect(entries()).toEqual([]);
  });

  it("says already for a suspended account, also without a reason, and keeps the first one", async () => {
    await suspendAccount(db, ADMIN, PERSON, REASON);
    const before = held(PERSON);
    expect(await suspendAccount(db, SUPER, PERSON, "Another")).toBe("already");
    expect(await suspendAccount(db, SUPER, PERSON, "")).toBe("already");
    expect(held(PERSON)).toEqual(before);
    expect(entries()).toHaveLength(1);
  });

  it("of two administrators at once, one makes the change and one entry is written", async () => {
    const results = await Promise.all([suspendAccount(db, ADMIN, PERSON, "First"), suspendAccount(db, SUPER, PERSON, "Second")]);
    expect(results.sort()).toEqual(["already", "ok"]);
    expect(entries()).toHaveLength(1);
    expect(entries()[0].administrator_id).toBe(held(PERSON).suspended_by);
  });

  it("of a suspension and a new role at once, only the first applies", async () => {
    expect(await Promise.all([suspendAccount(db, ADMIN, PERSON, REASON), addAdministrator(db, SUPER, PERSON)])).toEqual(["ok", "suspended"]);
    await restoreAccount(db, ADMIN, PERSON);
    expect(await Promise.all([addAdministrator(db, SUPER, PERSON), suspendAccount(db, ADMIN, PERSON, REASON)])).toEqual(["ok", "administrator"]);
    expect(held(PERSON)).toEqual(NONE);
  });

  it("the change and its entry are one batch, and the error does not carry the reason", async () => {
    exec("CREATE TRIGGER refuse_entry BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(ABORT, 'refused'); END");
    const error = await suspendAccount(db, ADMIN, PERSON, REASON).then(() => null, (e: unknown) => e as Error & { cause?: unknown });
    expect(error).toBeInstanceOf(Error);
    expect(`${error!.message} ${error!.stack} ${String(error!.cause)}`).not.toContain(REASON);
    expect(held(PERSON)).toEqual(NONE);
  });

  it("throws for someone who is not an administrator, whatever the reason", async () => {
    await expect(suspendAccount(db, OWNER, PERSON, REASON)).rejects.toThrow("not an administrator");
    await expect(suspendAccount(db, OWNER, PERSON, "")).rejects.toThrow("not an administrator");
    expect(held(PERSON)).toEqual(NONE);
  });
});

/** Waits out the millisecond of the restore: a session made in it is refused. */
const afterTheRestore = () => vi.waitFor(() =>
  expect(new Date().toISOString() > String(value(`SELECT sessions_from FROM users WHERE id = ${PERSON}`))).toBe(true));

describe("restoring an account", () => {
  it("clears the three columns and writes one entry", async () => {
    await suspendAccount(db, ADMIN, PERSON, REASON);
    expect(await restoreAccount(db, SUPER, PERSON)).toBe("ok");
    expect(held(PERSON)).toEqual(NONE);
    expect(entries()[1]).toMatchObject({ administrator_id: SUPER, action: "account_restored", subject_type: "user", subject_ref: String(PERSON) });
  });

  it("says already, or not found, and writes nothing; two at once give one entry", async () => {
    expect(await restoreAccount(db, ADMIN, PERSON)).toBe("already");
    expect(await restoreAccount(db, ADMIN, GONE)).toBe("not_found");
    expect(entries()).toEqual([]);
    suspendByHand();
    const results = await Promise.all([restoreAccount(db, ADMIN, PERSON), restoreAccount(db, SUPER, PERSON)]);
    expect(results.sort()).toEqual(["already", "ok"]);
    expect(entries()).toHaveLength(1);
  });

  it("throws for someone who is not an administrator", async () => {
    suspendByHand();
    await expect(restoreAccount(db, OWNER, PERSON)).rejects.toThrow("not an administrator");
    expect(held(PERSON).suspended_at).not.toBeNull();
  });
});

describe("what administrators read", () => {
  const suspension = async () => (await readPerson(db, PERSON))!.suspension;

  it("gives who, when and why, and nothing for an account in use", async () => {
    expect(await suspension()).toBeNull();
    await suspendAccount(db, ADMIN, PERSON, REASON);
    expect(await suspension()).toEqual({ at: held(PERSON).suspended_at, by: { id: ADMIN, name: "user2", deleted: false }, reason: REASON });
    exec(`UPDATE users SET deleted_at = '2026-12-01', admin_since = NULL WHERE id = ${ADMIN}`);
    expect((await suspension())!.by).toEqual({ id: ADMIN, name: null, deleted: true });
  });

  it("the record lists both changes about the person", async () => {
    await suspendAccount(db, ADMIN, PERSON, REASON);
    await restoreAccount(db, ADMIN, PERSON);
    expect((await listAdminActions(db, { person: PERSON })).map((l) => l.action)).toEqual(["account_restored", "account_suspended"]);
  });
});

describe("the open connections", () => {
  it("are closed on each of the person's sites, for that person only", async () => {
    exec(`INSERT INTO project_members (project_id, user_id, role) VALUES (${INVITED}, ${PERSON}, 'collaborator')`);
    await closeConnections(env(), db, PERSON);
    expect(evictions.sort()).toEqual([SITE, INVITED].map((s) => `${s} POST /notify-deleted?userId=${PERSON}`).sort());
  });

  it("a failure to close them is not an error, and its log names nobody", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    documentAnswers = () => { throw new Error("object unavailable"); };
    await expect(closeConnections(env(), db, PERSON)).resolves.toBeUndefined();
    memory.raw.exec("ALTER TABLE project_members RENAME TO elsewhere");
    await expect(closeConnections(env(), db, PERSON)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Ana|user3/);
  });
});

describe("the roles of a suspended account", () => {
  const rowOf = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0];

  it("it is no administrator, by the row and in a change it asks for", async () => {
    expect(isAdministrator(await rowOf(ADMIN))).toBe(true);
    suspendByHand(ADMIN);
    suspendByHand(SUPER);
    expect(isAdministrator(await rowOf(ADMIN))).toBe(false);
    expect(isSuperadmin(await rowOf(SUPER))).toBe(false);
    await expect(addAdministrator(db, ADMIN, PERSON)).rejects.toThrow("not an administrator");
    expect(value(`SELECT admin_since FROM users WHERE id = ${PERSON}`)).toBeNull();
  });

  it("cannot be made an administrator, and can be given instructor access", async () => {
    suspendByHand();
    expect(await addAdministrator(db, ADMIN, PERSON)).toBe("suspended");
    expect(value(`SELECT admin_since FROM users WHERE id = ${PERSON}`)).toBeNull();
    expect(entries()).toEqual([]);
    exec(`UPDATE users SET course_access = 0 WHERE id = ${PERSON}`);
    expect(await giveInstructorAccess(db, ADMIN, PERSON)).toBe("ok");
  });

  it("the administrator area answers it with the 404", async () => {
    suspendByHand(ADMIN);
    const request = await requestAs(ADMIN, "/admin");
    await expect(adminMiddleware(args(request), async () => new Response("in"))).rejects.toMatchObject({ status: 404 });
  });
});

describe("the ways into the application", () => {
  it("the session read finds nobody, and says the account is suspended", async () => {
    const request = await requestAs(PERSON, "/objects");
    expect((await readSignedInUser(request, env()))?.id).toBe(PERSON);
    suspendByHand();
    expect(await readSession(request, env())).toMatchObject({ user: null, hadSession: true, suspended: true });
    expect(await readSignedInUser(request, env())).toBeNull();
  });

  it("every page under the shell clears the cookie and goes to sign-in with the reason, which then stays there", async () => {
    suspendByHand();
    const request = await requestAs(PERSON, "/objects");
    const next = vi.fn(async () => new Response("reached"));
    const refused = await answer(() => authMiddleware(args(request), next as never));
    expect(next).not.toHaveBeenCalled();
    expect(refused.headers.get("Location")).toBe(SUSPENDED);
    expect(clearsCookie(refused, "__compositor_session")).toBe(true);
    // The browser drops the cookie, so the sign-in page renders and sends nobody on.
    const cookie = refused.headers.getSetCookie().find((c) => c.startsWith("__compositor_session="))!.split(";")[0];
    const signin = new Request(`https://compositor.test${SUSPENDED}`, { headers: { Cookie: cookie } });
    expect(await signinLoader(args(signin))).toBeNull();
  });

  it("a link from a Slack notice does the same", async () => {
    suspendByHand();
    const request = await requestAs(PERSON, "/r/load");
    const refused = await answer(() => requestLinkLoader(args(request)));
    expect(refused.headers.get("Location")).toBe(SUSPENDED);
    expect(clearsCookie(refused, "__compositor_session")).toBe(true);
  });

  it("a token refresh that returns after the suspension stores nothing and ends at the reason", async () => {
    const stale = (await db.select().from(users).where(eq(users.id, PERSON)))[0];
    stale.access_token_expires_at = new Date(Date.now() + 60_000).toISOString();
    stale.encrypted_refresh_token = await encrypt("refresh", KEY);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      suspendByHand();
      return Response.json({ access_token: "new", refresh_token: "new", expires_in: 28800, refresh_token_expires_in: 15897600 });
    });
    const refused = await answer(() => maybeRefreshToken(stale, env()));
    expect(refused.headers.get("Location")).toBe(SUSPENDED);
    expect(value(`SELECT encrypted_access_token FROM users WHERE id = ${PERSON}`)).toBe("a");
  });
});

describe("signing in with GitHub", () => {
  async function signIn(session: string | null = null, DB = asD1(memory)): Promise<Response> {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("access_token")) {
        return Response.json({ access_token: "new", refresh_token: "new", expires_in: 28800, refresh_token_expires_in: 15897600 });
      }
      return Response.json({ id: 1000 + PERSON, login: "renamed", name: "Renamed", email: "new@example.org" });
    });
    const storage = createStateCookieStorage(SECRET);
    const state = await storage.getSession();
    state.set("oauth_state", "s");
    state.set("returnTo", "/objects");
    const cookie = (await storage.commitSession(state)).split(";")[0];
    const request = new Request("https://compositor.test/auth/callback?code=c&state=s", {
      headers: { Cookie: [cookie, session].filter(Boolean).join("; ") },
    });
    return answer(() => callbackLoader(args(request, {}, { DB })));
  }
  const stored = () => value(`SELECT encrypted_access_token || encrypted_refresh_token || access_token_expires_at || github_login FROM users WHERE id = ${PERSON}`);

  it("creates no session and stores no token, and clears the state cookie", async () => {
    suspendByHand();
    const before = stored();
    const refused = await signIn();
    expect(refused.headers.get("Location")).toBe(SUSPENDED);
    expect(clearsCookie(refused, "__compositor_oauth_state")).toBe(true);
    const session = refused.headers.getSetCookie().filter((c) => c.startsWith("__compositor_session="));
    expect(session.every((c) => /^__compositor_session=;/.test(c))).toBe(true);
    expect(stored()).toBe(before);
    expect(value("SELECT count(*) FROM users")).toBe(5);
  });

  it("ends a session the browser already had, so the sign-in page shows the reason", async () => {
    suspendByHand();
    const refused = await signIn(await cookieFor(OWNER));
    expect(clearsCookie(refused, "__compositor_session")).toBe(true);
  });

  it("works again once the account is restored, and for everyone else throughout", async () => {
    suspendByHand();
    await restoreAccount(db, ADMIN, PERSON);
    await afterTheRestore();
    const accepted = await signIn();
    expect(accepted.headers.get("Location")).toBe("/objects");
    const cookie = accepted.headers.getSetCookie().find((c) => c.startsWith("__compositor_session="))!.split(";")[0];
    const user = await readSignedInUser(new Request("https://compositor.test/", { headers: { Cookie: cookie } }), env());
    expect(user).toMatchObject({ id: PERSON, github_login: "renamed" });
  });

  it("a suspension that lands while the sign-in finishes also ends the session it makes", async () => {
    const real = asD1(memory);
    const slow = (statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, {
      get(target, key) {
        const member = Reflect.get(target, key);
        if (typeof member !== "function") return member;
        if (key === "bind") return (...bound: unknown[]) => slow(target.bind(...bound));
        return async (...given: unknown[]) => {
          const result = await member.apply(target, given);
          await new Promise((resolve) => setTimeout(resolve, 5));
          await suspendAccount(db, ADMIN, PERSON, REASON);
          await new Promise((resolve) => setTimeout(resolve, 5));
          return result;
        };
      },
    });
    const DB = new Proxy(real, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => (/^update "users"/.test(sql) ? slow(target.prepare(sql)) : target.prepare(sql));
        const member = Reflect.get(target, key);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    const accepted = await signIn(null, DB);
    expect(held(PERSON).suspended_at).not.toBeNull();
    await restoreAccount(db, ADMIN, PERSON);
    const cookie = accepted.headers.getSetCookie().find((c) => c.startsWith("__compositor_session="))!.split(";")[0];
    expect(await readSignedInUser(new Request("https://compositor.test/", { headers: { Cookie: cookie } }), env())).toBeNull();
  });
});

describe("an invitation link", () => {
  const TOKEN = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
  beforeEach(() => {
    exec(`INSERT INTO project_invites (project_id, token, conferred_role, expires_at) VALUES (${INVITED}, '${TOKEN}', 'collaborator', '2999-01-01')`);
  });

  it("opened by a suspended person signs them out with the reason, and joins nothing", async () => {
    suspendByHand();
    for (const [run, form] of [[inviteLoader, undefined], [inviteAction, {}]] as const) {
      const request = await requestAs(PERSON, `/invite/${TOKEN}`, form);
      const refused = await answer(() => (run as (a: never) => unknown)(args(request, { token: TOKEN })));
      expect(refused.headers.get("Location")).toBe(SUSPENDED);
      expect(clearsCookie(refused, "__compositor_session")).toBe(true);
    }
    expect(value(`SELECT count(*) FROM project_members WHERE project_id = ${INVITED}`)).toBe(1);
    expect(value("SELECT used_at FROM project_invites")).toBeNull();
  });

  it("is offered as before to anyone else", async () => {
    const request = await requestAs(PERSON, `/invite/${TOKEN}`);
    expect(await inviteLoader(args(request, { token: TOKEN }))).toMatchObject({ state: "ready" });
  });
});

describe("the small writes that read the cookie themselves", () => {
  it("store nothing for a suspended person, and store for the same person restored", async () => {
    const send = async () => {
      await answer(async () => localeAction(args(await requestAs(PERSON, "/api/locale", { locale: "es" }))));
      await releaseAckAction(args(await requestAs(PERSON, "/api/release-ack", {})));
      await welcomeAckAction(args(await requestAs(PERSON, "/api/welcome-ack", { siteId: String(SITE) })));
      return {
        locale: value(`SELECT ui_locale FROM users WHERE id = ${PERSON}`),
        release: value(`SELECT last_seen_release FROM users WHERE id = ${PERSON}`),
        welcomed: value(`SELECT welcomed_at FROM project_members WHERE project_id = ${SITE} AND user_id = ${PERSON}`),
      };
    };
    suspendByHand();
    expect(await send()).toEqual({ locale: null, release: null, welcomed: null });
    await restoreAccount(db, ADMIN, PERSON);
    await afterTheRestore();
    expect(await send()).toEqual({ locale: "es", release: expect.any(String), welcomed: expect.any(String) });
  });
});

describe("a session cookie made before the suspension, once the account is restored", () => {
  const TOKEN = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
  const LATER = new Date(Date.now() + 3_600_000).toISOString();
  let old: Array<[string, Times]>;

  beforeEach(async () => {
    exec(`INSERT INTO project_invites (project_id, token, conferred_role, expires_at) VALUES (${INVITED}, '${TOKEN}', 'collaborator', '2999-01-01')`);
    const before = { createdAt: new Date(Date.now() - 1000).toISOString() };
    expect((await readSignedInUser(await requestAs(PERSON, "/", undefined, before), env()))?.id).toBe(PERSON);
    await suspendAccount(db, ADMIN, PERSON, REASON);
    await restoreAccount(db, ADMIN, PERSON);
    const at = String(value(`SELECT sessions_from FROM users WHERE id = ${PERSON}`));
    old = [
      ["made before", before],
      ["made at that moment", { createdAt: at }],
      ["with no creation time", { expires: LATER }],
      ["with a creation time that is no date", { createdAt: "not a date", expires: LATER }],
    ];
    // A session made in the same millisecond as the restore is refused, so the new ones here are made after it.
    await vi.waitFor(() => expect(new Date().toISOString() > at).toBe(true));
  });

  it("is an ended session on every page, with no word of a suspension and no loop", async () => {
    for (const [kind, times] of old) {
      const request = await requestAs(PERSON, "/objects", undefined, times);
      expect(await readSession(request, env()), kind).toMatchObject({ user: null, hadSession: true, suspended: false });
      const next = vi.fn(async () => new Response("reached"));
      const refused = await answer(() => authMiddleware(args(request), next as never));
      expect(next, kind).not.toHaveBeenCalled();
      expect(refused.headers.get("Location"), kind).toBe("/signin");
      expect(clearsCookie(refused, "__compositor_session"), kind).toBe(true);
      const cookie = refused.headers.getSetCookie().find((c) => c.startsWith("__compositor_session="))!.split(";")[0];
      expect(await signinLoader(args(new Request("https://compositor.test/signin", { headers: { Cookie: cookie } })))).toBeNull();
    }
  });

  it("is an ended session on an invitation link, which joins nothing", async () => {
    for (const [kind, times] of old) {
      for (const [run, form] of [[inviteLoader, undefined], [inviteAction, {}]] as const) {
        const request = await requestAs(PERSON, `/invite/${TOKEN}`, form, times);
        const refused = await answer(() => (run as (a: never) => unknown)(args(request, { token: TOKEN })));
        expect(refused.headers.get("Location"), kind).toBe(`/signin?returnTo=${encodeURIComponent(`/invite/${TOKEN}`)}`);
        expect(clearsCookie(refused, "__compositor_session"), kind).toBe(true);
      }
    }
    expect(value("SELECT used_at FROM project_invites")).toBeNull();
    const again = await requestAs(PERSON, `/invite/${TOKEN}`);
    expect(await inviteLoader(args(again, { token: TOKEN }))).toMatchObject({ state: "ready" });
  });

  it("stores none of the small writes", async () => {
    for (const [kind, times] of old) {
      await answer(async () => localeAction(args(await requestAs(PERSON, "/api/locale", { locale: "es" }, times))));
      await releaseAckAction(args(await requestAs(PERSON, "/api/release-ack", {}, times)));
      await welcomeAckAction(args(await requestAs(PERSON, "/api/welcome-ack", { siteId: String(SITE) }, times)));
      expect(value(`SELECT ui_locale FROM users WHERE id = ${PERSON}`), kind).toBeNull();
      expect(value(`SELECT last_seen_release FROM users WHERE id = ${PERSON}`), kind).toBeNull();
      expect(value(`SELECT welcomed_at FROM project_members WHERE project_id = ${SITE} AND user_id = ${PERSON}`), kind).toBeNull();
    }
  });

  it("a new session works", async () => {
    expect((await readSignedInUser(await requestAs(PERSON, "/"), env()))?.id).toBe(PERSON);
  });
});

describe("deleting the account", () => {
  it("clears the suspension with the rest", async () => {
    suspendByHand();
    await tombstoneAccount(db, PERSON, new Date().toISOString());
    expect(held(PERSON)).toEqual(NONE);
    expect(value(`SELECT sessions_from FROM users WHERE id = ${PERSON}`)).toBeNull();
    expect(value(`SELECT deleted_at FROM users WHERE id = ${PERSON}`)).not.toBeNull();
  });
});
