/**
 * The Administrators page's action: what an administrator can cause by
 * clicking is answered with data or a redirect; a person who stopped being an
 * administrator mid-request gets the area's 404.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterContextProvider } from "react-router";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { adminContext } from "~/middleware/admin.server";
import { action, loader } from "~/routes/_admin.administrators";

let memory: MemoryD1;

function user(id: number, login: string, extra = "") {
  memory.raw.exec(
    `INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at) VALUES (${id}, ${id}, '${login}', 'e', 'e', '2099-01-01', '2099-01-01')`);
  if (extra) memory.raw.exec(`UPDATE users SET ${extra} WHERE id = ${id}`);
}
const adminRow = (id: number) => memory.raw.prepare("SELECT * FROM users WHERE id = ?").get(id) as never;
const count = () => (memory.raw.prepare("SELECT count(*) AS n FROM admin_actions").get() as { n: number }).n;

async function post(actorId: number, fields: Record<string, string>, actorRow: never = adminRow(actorId)) {
  const context = new RouterContextProvider();
  context.set(adminContext, actorRow);
  (context as unknown as { cloudflare: unknown }).cloudflare = { env: { DB: asD1(memory) } };
  const body = new URLSearchParams(fields);
  const request = new Request("http://x/admin/administrators", { method: "POST", body });
  try {
    return await action({ request, context, params: {} } as never);
  } catch (thrown) {
    return thrown as Response;
  }
}

beforeEach(() => {
  memory = createMemoryD1();
  user(1, "super", "admin_since = '2026-01-01'");
  user(2, "admin", "admin_since = '2026-02-01', admin_added_by = 1");
  user(3, "Newcomer");
  user(4, "gone", "deleted_at = '2026-03-01'");
});
afterEach(() => memory.close());

describe("adding", () => {
  it("finds the account by username, in any case, and adds it", async () => {
    expect(await post(1, { intent: "add", username: "@newcomer" })).toEqual({ notice: { kind: "added", name: "@Newcomer" } });
    expect(count()).toBe(1);
  });
  it("says so when there is no live account with that username", async () => {
    expect(await post(1, { intent: "add", username: "nobody" })).toEqual({ notice: { kind: "no_account", username: "nobody" } });
    expect(await post(1, { intent: "add", username: "gone" })).toMatchObject({ notice: { kind: "no_account" } });
    expect(count()).toBe(0);
  });
  it("names who added the person first when two administrators add at once", async () => {
    await post(1, { intent: "add", username: "newcomer" });
    expect(await post(2, { intent: "add", username: "newcomer" })).toEqual({ notice: { kind: "already_added", name: "@Newcomer", by: "@super" } });
    expect(count()).toBe(1);
  });
});

describe("two accounts with one username in different case", () => {
  it("adds nobody and says so", async () => {
    user(6, "NEWCOMER");
    expect(await post(1, { intent: "add", username: "newcomer" })).toEqual({ notice: { kind: "ambiguous", username: "newcomer" } });
    expect(count()).toBe(0);
    expect((adminRow(3) as { admin_since: string | null }).admin_since).toBeNull();
    expect((adminRow(6) as { admin_since: string | null }).admin_since).toBeNull();
  });
});

describe("a post that names no known action", () => {
  it("is answered with 404", async () => {
    expect(((await post(1, {})) as Response).status).toBe(404);
    expect(((await post(1, { intent: "wipe" })) as Response).status).toBe(404);
  });
});

describe("removing", () => {
  it("answers with data when it removes someone else", async () => {
    expect(await post(1, { intent: "remove", user_id: "2" })).toEqual({ notice: { kind: "removed", name: "@admin" } });
  });
  it("sends a person who removes themself to their Start page", async () => {
    const answer = (await post(2, { intent: "remove", user_id: "2" })) as Response;
    expect(answer.status).toBe(302);
    expect(answer.headers.get("Location")).toBe("/start");
    expect((adminRow(2) as { admin_since: string | null }).admin_since).toBeNull();
  });
  it("refuses the superadmin with a notice, and changes nothing", async () => {
    expect(await post(2, { intent: "remove", user_id: "1" })).toEqual({ notice: { kind: "superadmin", name: "@super" } });
    expect(count()).toBe(0);
  });
  it("names who removed the person first", async () => {
    await post(1, { intent: "remove", user_id: "2" });
    memory.raw.exec("UPDATE users SET admin_since = '2026-02-01', admin_added_by = 1 WHERE id = 2");
    await post(1, { intent: "remove", user_id: "2" });
    memory.raw.exec("UPDATE users SET admin_since = NULL, admin_added_by = NULL WHERE id = 2");
    user(5, "third", "admin_since = '2026-02-03', admin_added_by = 1");
    expect(await post(5, { intent: "remove", user_id: "2" })).toEqual({
      notice: { kind: "already_removed", name: "@admin", by: "@super" },
    });
  });
});

it("names nobody for an older removal when the person was added again since", async () => {
  await post(1, { intent: "remove", user_id: "2" });
  await post(1, { intent: "add", username: "admin" });
  memory.raw.exec("UPDATE users SET admin_since = NULL, admin_added_by = NULL WHERE id = 2");
  expect(await post(1, { intent: "remove", user_id: "2" })).toEqual({
    notice: { kind: "already_removed", name: "@admin", by: null },
  });
});

describe("the record's About column", () => {
  async function aboutOf(ref: string, type: string) {
    memory.raw.exec(`INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, created_at) VALUES (1, 'x', '${type}', '${ref}', 'done', '2026-05-01T00:00:00Z')`);
    const context = new RouterContextProvider();
    context.set(adminContext, adminRow(1));
    (context as unknown as { cloudflare: unknown }).cloudflare = { env: { DB: asD1(memory) } };
    const data = (await loader({ request: new Request("http://x/admin/administrators"), context, params: {} } as never)) as { record: Array<{ about: unknown }> };
    return data.record[0].about;
  }
  it("shows an application's applicant, and a deleted account as deleted", async () => {
    memory.raw.exec(`INSERT INTO instructor_applications (id, user_id, name, email, plan, language, created_at) VALUES (7, 3, 'N', 'n@x', 'p', 'en', '2026-05-01')`);
    expect(await aboutOf("7", "application")).toEqual({
      kind: "person", person: { id: 3, name: "Newcomer", deleted: false }, link: { source: "application", ref: "7" },
    });
    expect(await aboutOf("99", "application")).toEqual({ kind: "person", person: { id: 0, name: null, deleted: true } });
  });
  it("links no application whose account is deleted or whose row is gone", async () => {
    memory.raw.exec(`INSERT INTO instructor_applications (id, user_id, name, email, plan, language, created_at) VALUES (8, 4, 'N', 'n@x', 'p', 'en', '2026-05-01')`);
    expect(await aboutOf("8", "application")).toEqual({ kind: "person", person: { id: 4, name: null, deleted: true } });
  });
  it("links the request from telar.org that an access was given for", async () => {
    memory.raw.exec(`INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, request_ref, created_at) VALUES (1, 'access_given', 'user', '3', 'done', 'telar:r 9', '2026-05-02T00:00:00Z')`);
    const context = new RouterContextProvider();
    context.set(adminContext, adminRow(1));
    (context as unknown as { cloudflare: unknown }).cloudflare = { env: { DB: asD1(memory) } };
    const data = (await loader({ request: new Request("http://x/admin/administrators"), context, params: {} } as never)) as { record: Array<{ about: unknown }> };
    expect(data.record[0].about).toEqual({
      kind: "person", person: { id: 3, name: "Newcomer", deleted: false }, link: { source: "telar", ref: "r 9" },
    });
  });
  it("links a request or a showcase project, and prints nothing for an unknown type", async () => {
    expect(await aboutOf("12", "telar_request")).toEqual({ kind: "link", source: "telar", ref: "12" });
    expect(await aboutOf("s1", "showcase")).toEqual({ kind: "link", source: "showcase", ref: "s1" });
    expect(await aboutOf("z", "mystery")).toEqual({ kind: "none" });
  });
});

describe("the record's titles", () => {
  const line = (type: string, ref: string) =>
    memory.raw.exec(`INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, created_at) VALUES (1, 'x', '${type}', '${ref}', 'done', '2026-05-01T00:00:00Z')`);
  async function read(SHOWCASE?: unknown) {
    const context = new RouterContextProvider();
    context.set(adminContext, adminRow(1));
    (context as unknown as { cloudflare: unknown }).cloudflare = { env: { DB: asD1(memory), ...(SHOWCASE ? { SHOWCASE } : {}) } };
    const data = (await loader({ request: new Request("http://x/admin/administrators"), context, params: {} } as never)) as { record: Array<{ about: unknown }> };
    return data.record.map((r) => r.about);
  }
  const answering = (titles: Record<string, unknown>) => ({ titles: vi.fn(async () => titles) });
  const plain = (source: "telar" | "showcase", ref: string) => ({ kind: "link", source, ref });

  it("links with the project's title, asking once for the ids on the page, and never names who sent a request", async () => {
    line("showcase", "s1");
    line("telar_request", "t1");
    line("showcase", "s1");
    const service = answering({ s1: "Landscapes", t1: "Rosa Gil" });
    expect(await read(service)).toEqual([
      { ...plain("showcase", "s1"), title: "Landscapes" },
      plain("telar", "t1"),
      { ...plain("showcase", "s1"), title: "Landscapes" },
    ]);
    expect(service.titles).toHaveBeenCalledTimes(1);
    expect(service.titles).toHaveBeenCalledWith(["s1"]);
  });

  it("keeps the plain line when the id is unknown or the title is empty or not text", async () => {
    line("showcase", "s1"); line("showcase", "s2"); line("showcase", "s3");
    expect(await read(answering({ s2: "   ", s3: 5 }))).toEqual([plain("showcase", "s3"), plain("showcase", "s2"), plain("showcase", "s1")]);
  });

  it("cuts a long title short", async () => {
    line("showcase", "s1");
    const [about] = (await read(answering({ s1: "\u{1F600}".repeat(500) }))) as Array<{ title: string }>;
    expect([...about.title]).toHaveLength(121);
    expect(about.title).not.toMatch(/\p{Surrogate}/u);
  });

  it.each([
    ["no service", undefined],
    ["a service that fails", { titles: async () => { throw new Error("down"); } }],
    ["an older service without the method", {}],
    ["a service that does not answer in time", { titles: () => new Promise(() => {}) }],
  ])("reads as it did with %s", async (_name, service) => {
    line("showcase", "s1");
    vi.useFakeTimers();
    try {
      const pending = read(service);
      await vi.advanceTimersByTimeAsync(1100);
      expect(await pending).toEqual([plain("showcase", "s1")]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not call the service when the page has no such lines", async () => {
    line("user", "3");
    line("telar_request", "t1");
    const service = answering({});
    await read(service);
    expect(service.titles).not.toHaveBeenCalled();
  });

  it("never logs a title", async () => {
    line("showcase", "s1");
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await read({ titles: async () => { throw new Error("Landscapes"); } });
    await read(answering({ s1: "Landscapes" }));
    expect(JSON.stringify([...log.mock.calls, ...error.mock.calls])).not.toContain("Landscapes");
    log.mockRestore(); error.mockRestore();
  });
});

it("an administrator removed before the request is answered with 404", async () => {
  const readAtRequestStart = adminRow(2);
  memory.raw.exec("UPDATE users SET admin_since = NULL, admin_added_by = NULL WHERE id = 2");
  const answer = (await post(2, { intent: "add", username: "newcomer" }, readAtRequestStart)) as Response;
  expect(answer.status).toBe(404);
  expect(count()).toBe(0);
});

it("an administrator removed while the form was read gets 404 even when the form would only be answered with a notice", async () => {
  const readAtRequestStart = adminRow(2);
  memory.raw.exec("UPDATE users SET admin_since = NULL, admin_added_by = NULL WHERE id = 2");
  for (const fields of [{ intent: "add", username: "" }, { intent: "add", username: "nobody" }, { intent: "remove", user_id: "0" }] as Array<Record<string, string>>) {
    expect(((await post(2, fields, readAtRequestStart)) as Response).status).toBe(404);
  }
  expect(count()).toBe(0);
});
