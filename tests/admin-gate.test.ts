/**
 * To anyone who is not an administrator, an address under /admin is an address
 * that does not exist. The whole answers are compared, headers and bodies, as
 * the Worker's request handler gives them: the page, the data request and the
 * route manifest. The sign-in chain a Slack link starts is followed through the
 * same handler.
 *
 * @version v1.6.0-beta
 */

import { RouterContextProvider, type ServerBuild } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appBuild } from "./helpers/app-build";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { createSessionStorage, createStateCookieStorage } from "~/lib/session.server";
import { createGatedRequestHandler, namesAdminArea } from "../workers/admin-gate";

const SECRET = "test-session-secret";
const ORIGIN = "https://compositor.test";
const DAY = 24 * 3600_000;

let build: ServerBuild;
let memory: MemoryD1;
let reads: number;
let refuse: boolean;

beforeAll(async () => {
  build = await appBuild();
}, 120_000);

beforeEach(() => {
  memory = createMemoryD1();
  reads = 0;
  refuse = false;
  addUser(1, "2026-01-01T00:00:00Z");
  addUser(2, null);
});
afterEach(() => {
  memory.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function addUser(id: number, adminSince: string | null, over: { deleted?: boolean; course?: number } = {}) {
  memory
    .prepare(
      `INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token,
        access_token_expires_at, refresh_token_expires_at, course_access, deleted_at, admin_since)
       VALUES (?, ?, ?, 'a', 'r', '2999-01-01', '2999-01-01', ?, ?, ?)`,
    )
    .bind(id, 1000 + id, `user${id}`, over.course ?? 0, over.deleted ? "2026-02-01T00:00:00Z" : null, adminSince)
    .runNow();
}

async function cookieFor(userId: number, createdAt = Date.now()): Promise<string> {
  const storage = createSessionStorage(SECRET);
  const session = await storage.getSession();
  session.set("userId", userId);
  session.set("createdAt", new Date(createdAt).toISOString());
  return (await storage.commitSession(session)).split(";")[0];
}

function send(address: string, init: RequestInit & { cookie?: string | null } = {}): Promise<Response> {
  const real = asD1(memory) as unknown as Record<string, unknown>;
  const DB = new Proxy(real, {
    get(target, key) {
      const value = target[key as string];
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (key === "prepare") reads += 1;
        if (refuse) throw new Error("refused");
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const { cookie, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (cookie) headers.set("Cookie", cookie);
  const context = new RouterContextProvider();
  (context as unknown as { cloudflare: unknown }).cloudflare = {
    env: {
      DB,
      SESSION_SECRET: SECRET,
      ENCRYPTION_KEY: "0".repeat(64),
      GITHUB_CLIENT_ID: "id",
      GITHUB_CLIENT_SECRET: "secret",
      GITHUB_CALLBACK_URL: `${ORIGIN}/auth/callback`,
      ENVIRONMENT: "development",
    },
    ctx: { waitUntil() {} },
  };
  return createGatedRequestHandler(async () => build, "production")(
    new Request(ORIGIN + address, { ...rest, headers, redirect: "manual" }),
    context,
  );
}

/** The whole answer, with the word that was asked for taken out. */
async function whole(address: string, word: string, init: Parameters<typeof send>[1]) {
  const res = await send(address, init);
  const body = (await res.text()).replaceAll(word, "<asked>");
  return { status: res.status, statusText: res.statusText, headers: [...res.headers], body };
}

/** An answer without what it says about caching, which differs for the area's manifest. */
const uncached = (answer: Awaited<ReturnType<typeof whole>>) => ({
  ...answer,
  headers: answer.headers.filter(([name]) => name !== "cache-control"),
});

/** Two first segments of one length; the second belongs to no route. */
const ADDRESSES: Array<[word: string, unknown: string, rest: string]> = [
  ["admin", "nimda", ""],
  ["admin", "nimda", "/"],
  ["admin", "nimda", "/people"],
  ["admin", "nimda", "/people/7"],
  ["admin", "nimda", "/people/7%0Ab"],
  ["admin", "nimda", "//people//"],
  ["admin", "nimda", "/review/telar/7?a=b"],
  ["admin", "nimda", "/statistics.csv"],
  ["admin", "nimda", "/people.csv"],
  ["admin", "nimda", "/sites.csv?q=a"],
  ["admin", "nimda", "/no-such-page"],
  ["ADMIN", "NIMDA", "/Sites"],
  ["%61dmin", "%6eimda", "/load"],
  ["admin", "nimda", ".data"],
  ["admin", "nimda", ".data?_routes=routes%2F_admin"],
  ["admin", "nimda", ".data?_routes=routes%2F_admin._index"],
  ["admin", "nimda", "/.data"],
  ["admin", "nimda", "/people.data"],
  ["admin", "nimda", "/people/7.data?_routes=routes%2F_admin.people.%24userId"],
  ["%41dmin", "%4eimda", "/sites.data"],
];

const MANIFEST: Array<(word: string) => string> = [
  (w) => `/__manifest?version=v&paths=%2F${w}`,
  (w) => `/__manifest?paths=%2F${w}%2Fpeople%2F7&version=v`,
  (w) => `/__manifest?version=v&paths=${w}`,
  (w) => `/__manifest?version=v&paths=%2F${w.toUpperCase()}%2F`,
  (w) => `/__manifest?version=v&paths=%2F${w}%3Fa`,
  (w) => `/__manifest?version=v&paths=%2Fstart%2C%2F${w}%2Fsites`,
  (w) => `/__manifest?version=old&paths=%2F${w}`,
];

const WHO: Record<string, () => Promise<string | null>> = {
  "signed out": async () => null,
  "an author": () => cookieFor(2),
  "an instructor": async () => {
    addUser(3, null, { course: 1 });
    return cookieFor(3);
  },
  "a deleted administrator": async () => {
    addUser(4, "2026-01-01T00:00:00Z", { deleted: true });
    return cookieFor(4);
  },
  "an administrator whose session is past its limit": () => cookieFor(1, Date.now() - 8 * DAY),
};

describe("an address under /admin, to anyone who is not an administrator", () => {
  for (const [who, cookieOf] of Object.entries(WHO)) {
    it(`is answered to ${who} as one that does not exist: page and data, GET, HEAD and POST`, async () => {
      const cookie = await cookieOf();
      for (const method of ["GET", "HEAD", "POST"]) {
        for (const [word, unknown, rest] of ADDRESSES) {
          const init = () => ({ method, cookie, body: method === "POST" ? new URLSearchParams({ intent: "x" }) : undefined });
          const asked = await whole(`/${word}${rest}`, word, init());
          const label = `${method} /${word}${rest}`;
          expect({ label, ...asked }).toEqual({ label, ...(await whole(`/${unknown}${rest}`, unknown, init())) });
          expect({ label, status: asked.status }).toEqual({ label, status: 404 });
          expect(asked.headers).toContainEqual(["cache-control", "private, no-store"]);
          if (method !== "HEAD" && !rest.includes("_routes")) expect(asked.body).not.toContain("_admin");
        }
      }
    });

    it(`is not in the route manifest for ${who}, in an answer that is not kept`, async () => {
      const cookie = await cookieOf();
      for (const address of MANIFEST) {
        const asked = await whole(address("admin"), "admin", { cookie });
        expect({ address: address("admin"), ...uncached(asked) }).toEqual({
          address: address("admin"),
          ...uncached(await whole(address("nimda"), "nimda", { cookie })),
        });
        expect(asked.headers).toContainEqual(["cache-control", "private, no-store"]);
      }
    });
  }

  it("is answered the same way to a POST from another site", async () => {
    const init = () => ({ method: "POST", headers: { Origin: "https://evil.example" }, body: new URLSearchParams({ a: "b" }) });
    expect(await whole("/admin", "admin", init())).toEqual(await whole("/nimda", "nimda", init()));
  });
});

describe("an administrator", () => {
  it("is shown an error, not an unknown address, when the database refuses the read", async () => {
    const cookie = await cookieFor(1);
    refuse = true;
    expect((await send("/admin", { cookie })).status).toBe(500);
  });

  it("is not told of the area by the manifest when the database refuses the read, and neither is anyone else", async () => {
    refuse = true;
    for (const id of [1, 2]) {
      const res = await send("/__manifest?version=v&paths=%2Fadmin%2Fpeople", { cookie: await cookieFor(id) });
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain("_admin");
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(reads).toBeGreaterThan(0);
  });

  it("is answered from the area, and nothing of it is stored", async () => {
    const cookie = await cookieFor(1);
    const pages = ["", "/review", "/people", "/people/1", "/sites", "/statistics", "/statistics.csv", "/people.csv", "/sites.csv", "/load", "/administrators"];
    for (const page of pages) {
      for (const suffix of page.endsWith(".csv") ? [""] : ["", ".data"]) {
        const address = `/admin${page}${suffix}`;
        const res = await send(address, { cookie });
        expect({ address, status: res.status, cache: res.headers.get("Cache-Control") }).toEqual({
          address,
          status: 200,
          cache: "private, no-store",
        });
        if (!page.endsWith(".csv")) expect(await res.text()).toContain("routes/_admin");
      }
    }
  });

  it("finds the area in the manifest, in an answer no shared cache may keep", async () => {
    const res = await send("/__manifest?version=v&paths=%2Fadmin%2Fpeople", { cookie: await cookieFor(1) });
    expect(Object.keys((await res.json()) as object)).toContain("routes/_admin.people");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("what the check costs", () => {
  it("reads nothing for an address outside the area, or a manifest request that does not name it", async () => {
    const cookie = await cookieFor(1);
    for (const address of ["/nimda", "/administrator", "/signin", "/__manifest?version=v&paths=%2Fstart%2C%2Fr%2Fadmin"]) {
      expect({ address, named: namesAdminArea(new URL(ORIGIN + address)) }).toEqual({ address, named: false });
      await send(address, { cookie });
      expect({ address, reads }).toEqual({ address, reads: 0 });
    }
  });

  it("reads nothing for a person without a session, and one row for a person with one", async () => {
    await send("/admin");
    expect(reads).toBe(0);
    await send("/admin", { cookie: await cookieFor(2) });
    expect(reads).toBe(1);
  });

  it("leaves the manifest answer about other pages as it was", async () => {
    const res = await send("/__manifest?version=v&paths=%2Fstart");
    expect(res.headers.get("Cache-Control")).toContain("immutable");
  });
});

/** GitHub's two answers to a sign-in: the tokens, and who they belong to. */
function stubGitHub() {
  vi.stubGlobal("fetch", async (input: string | URL | Request) =>
    String(input instanceof Request ? input.url : input).includes("access_token")
      ? Response.json({ access_token: "a", refresh_token: "r", expires_in: 28800, refresh_token_expires_in: 9e6 })
      : Response.json({ id: 1001, login: "user1", name: null, email: null }),
  );
}

it("the callback sends a person to their dashboard when the destination kept for them is not on this site", async () => {
  stubGitHub();
  const storage = createStateCookieStorage(SECRET);
  for (const [returnTo, location] of [["/\\evil.example", "/dashboard"], ["/r/load", "/r/load"]]) {
    const session = await storage.getSession();
    session.set("oauth_state", "s");
    session.set("returnTo", returnTo);
    const cookie = (await storage.commitSession(session)).split(";")[0];
    expect((await send("/auth/callback?code=c&state=s", { cookie })).headers.get("Location")).toBe(location);
  }
});

/** A browser's cookies, for one site. */
class Jar {
  private held = new Map<string, string>();
  constructor(first: string) {
    this.take([first]);
  }
  take(lines: string[]) {
    for (const line of lines) {
      const [pair, ...attributes] = line.split("; ");
      const at = pair.indexOf("=");
      const gone = attributes.some((a) => a === "Max-Age=0" || a.startsWith("Expires=Thu, 01 Jan 1970"));
      if (gone) this.held.delete(pair.slice(0, at));
      else this.held.set(pair.slice(0, at), pair.slice(at + 1));
    }
  }
  toString() {
    return [...this.held].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

describe("a Slack link opened with a cookie that no longer works", () => {
  const STALE: Record<string, () => Promise<string>> = {
    "past its limit": () => cookieFor(1, Date.now() - 8 * DAY),
    "of a deleted account": async () => {
      addUser(5, null, { deleted: true });
      return cookieFor(5);
    },
  };

  for (const [what, cookieOf] of Object.entries(STALE)) {
    it(`leads through sign-in to the request, for a session ${what}`, async () => {
      const jar = new Jar(await cookieOf());
      const visited: string[] = [];
      const open = async (address: string, init: RequestInit = {}) => {
        for (let hop = 0; hop < 10; hop++) {
          visited.push(address);
          const res = await send(address, { ...init, cookie: jar.toString() });
          jar.take(res.headers.getSetCookie());
          const next = res.headers.get("Location");
          if (!next || next.startsWith("https://")) return { res, next };
          address = next;
          init = {};
        }
        throw new Error(`no end: ${visited.join(" ")}`);
      };

      const signIn = "/signin?returnTo=%2Fr%2Fshowcase%2Fx";
      const page = await open("/r/showcase/x");
      expect(page.res.status).toBe(200);
      expect(visited).toEqual(["/r/showcase/x", signIn]);

      const toGitHub = await open(signIn, { method: "POST", body: new URLSearchParams() });
      const state = new URL(toGitHub.next!).searchParams.get("state")!;

      stubGitHub();
      visited.length = 0;
      await open(`/auth/callback?code=c&state=${state}`);
      expect(visited.slice(1)).toEqual(["/r/showcase/x", "/admin/review/showcase/x"]);
    });
  }

  it("sets no cookie when there was none to clear", async () => {
    const res = await send("/r/showcase/x");
    expect(res.status).toBe(302);
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});
