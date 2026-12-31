/**
 * The /apply route against the real schema in memory: what a submission
 * stores, what comes back when it is refused, the notice sent after it, and
 * the account's own details used to fill the form.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";

import * as schema from "~/db/schema";
import { users, instructor_applications } from "~/db/schema";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";

vi.mock("~/middleware/auth.server", () => ({ userContext: Symbol("userContext") }));
vi.mock("~/i18n/i18next.server", () => ({ getLocale: vi.fn(async () => "es") }));

import { action, loader } from "~/routes/_app.apply";

let memory: MemoryD1;
let db: ReturnType<typeof drizzle<typeof schema>>;
let fetchMock: ReturnType<typeof vi.fn>;
let waiting: Promise<unknown>[];

const future = () => new Date(Date.now() + 48 * 3600 * 1000).toISOString();
const EMAIL = "private.address@example.org";
const PLAN = "A distinctive plan sentence about maps.";

async function seedUser(over: Partial<typeof users.$inferInsert> = {}): Promise<number> {
  const rows = await db
    .insert(users)
    .values({
      github_id: Math.floor(Math.random() * 1e9),
      github_login: "tester",
      encrypted_access_token: "enc",
      encrypted_refresh_token: "enc",
      access_token_expires_at: future(),
      refresh_token_expires_at: future(),
      ...over,
    })
    .returning({ id: users.id });
  return rows[0].id;
}

function context(userId: number, envOver: Record<string, unknown> = {}, access = false) {
  return {
    get: () => ({
      id: userId,
      github_login: "tester",
      github_name: "Tester Name",
      github_email: "held@example.org",
      course_access: access,
    }),
    cloudflare: {
      env: { DB: asD1(memory), ...envOver },
      ctx: { waitUntil: (p: Promise<unknown>) => void waiting.push(p) },
    },
  };
}

function post(userId: number, fields: Record<string, string>, envOver: Record<string, unknown> = {}) {
  return action({
    request: new Request("https://compositor.example/apply", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    }),
    context: context(userId, envOver),
    params: {},
  } as never);
}

const form = (over: Record<string, string> = {}) => ({
  name: "Ana Pérez",
  email: EMAIL,
  institution: "Universidad Ejemplo",
  plan: PLAN,
  starts: "",
  ...over,
});

beforeEach(() => {
  memory = createMemoryD1();
  db = drizzle(asD1(memory), { schema });
  waiting = [];
  fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  memory.close();
});

describe("/apply action", () => {
  it("stores the application in the person's interface language and sends them to their account", async () => {
    const id = await seedUser();
    const res = (await post(id, form())) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/account");
    const rows = await db.select().from(instructor_applications).where(eq(instructor_applications.user_id, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "waiting", language: "es", email: EMAIL });
  });

  it("keeps what was typed when a field is refused, and stores nothing", async () => {
    const id = await seedUser();
    const res = (await post(id, form({ email: "nope", institution: "Kept institution" }))) as {
      errors: Record<string, string>;
      values: Record<string, string>;
    };
    expect(res.errors).toEqual({ email: "invalid" });
    expect(res.values).toMatchObject({ name: "Ana Pérez", email: "nope", institution: "Kept institution", plan: PLAN });
    expect(await db.select().from(instructor_applications)).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers the second of two submissions with the waiting application, not an error", async () => {
    const id = await seedUser();
    await post(id, form({ name: "First" }));
    const second = (await post(id, form({ name: "Second" }))) as { reason: string; errors: object };
    expect(second.reason).toBe("already_waiting");
    expect(second.errors).toEqual({});
    expect(await db.select().from(instructor_applications)).toHaveLength(1);
  });

  it("posts a notice with the name, institution, and link, and neither the email nor the plan", async () => {
    const id = await seedUser();
    await post(id, form(), { SLACK_WEBHOOK_URL: "https://hooks.example/abc", COMPOSITOR_URL: "https://compositor.example" });
    await Promise.all(waiting);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toBe("https://hooks.example/abc");
    const sent = JSON.parse(init.body).text as string;
    const row = (await db.select().from(instructor_applications))[0];
    expect(sent).toContain("Ana Pérez");
    expect(sent).toContain("Universidad Ejemplo");
    expect(sent).toContain(`https://compositor.example/r/application/${row.id}`);
    expect(init.body).not.toContain(EMAIL);
    expect(init.body).not.toContain("distinctive plan");
  });

  it("posts nothing for a refused submission or a second one", async () => {
    const id = await seedUser();
    const env = { SLACK_WEBHOOK_URL: "https://hooks.example/abc" };
    await post(id, form({ name: "" }), env);
    await post(id, form(), env);
    await post(id, form(), env);
    await Promise.all(waiting);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe("applying again", () => {
    const env = { SLACK_WEBHOOK_URL: "https://hooks.example/abc" };

    it("stores the application but sends no second notice after a withdrawal within a day", async () => {
      const id = await seedUser();
      await post(id, form(), env);
      await post(id, { intent: "withdraw" });
      const res = (await post(id, form({ name: "Again" }), env)) as Response;
      await Promise.all(waiting);
      expect(res.headers.get("Location")).toBe("/account");
      expect(await db.select().from(instructor_applications).where(eq(instructor_applications.status, "waiting"))).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("sends a notice again when the application withdrawn was sent more than a day ago", async () => {
      const id = await seedUser();
      await post(id, form(), env);
      await post(id, { intent: "withdraw" });
      memory.raw.exec(`UPDATE instructor_applications SET created_at = '${new Date(Date.now() - 25 * 3600 * 1000).toISOString()}'`);
      await post(id, form({ name: "Again" }), env);
      await Promise.all(waiting);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("sends a notice again after a refusal", async () => {
      const id = await seedUser();
      await post(id, form(), env);
      memory.raw.exec(`UPDATE instructor_applications SET status = 'declined', note = 'No.' WHERE user_id = ${id}`);
      await post(id, form({ name: "Again" }), env);
      await Promise.all(waiting);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("sends a notice again after a refusal, also when an earlier application was withdrawn that day", async () => {
      const id = await seedUser();
      await post(id, form(), env);
      await post(id, { intent: "withdraw" });
      await post(id, form(), env);
      memory.raw.exec(`UPDATE instructor_applications SET status = 'declined', note = 'No.' WHERE user_id = ${id} AND status = 'waiting'`);
      await post(id, form({ name: "Again" }), env);
      await Promise.all(waiting);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("does not count another person's withdrawal", async () => {
      const a = await seedUser();
      const b = await seedUser({ github_login: "other" });
      await post(a, form(), env);
      await post(a, { intent: "withdraw" });
      await post(b, form(), env);
      await Promise.all(waiting);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("sends no link when the Compositor's address is not set", async () => {
    const id = await seedUser();
    await post(id, form(), { SLACK_WEBHOOK_URL: "https://hooks.example/abc" });
    await Promise.all(waiting);
    const sent = JSON.parse((fetchMock.mock.calls[0] as [string, { body: string }])[1].body).text as string;
    expect(sent).not.toContain("/r/application");
  });

  it("a notice that cannot be sent changes nothing", async () => {
    fetchMock.mockRejectedValue(new Error("https://hooks.example/secret-path failed"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await seedUser();
    const res = (await post(id, form(), { SLACK_WEBHOOK_URL: "https://hooks.example/secret-path" })) as Response;
    await Promise.all(waiting);
    expect(res.status).toBe(302);
    expect(await db.select().from(instructor_applications)).toHaveLength(1);
    expect(errors.mock.calls.flat().join(" ")).not.toContain("secret-path");
    errors.mockRestore();
  });

  it("withdraws the waiting application", async () => {
    const id = await seedUser();
    await post(id, form());
    const res = (await post(id, { intent: "withdraw" })) as Response;
    expect(res.headers.get("Location")).toBe("/account");
    expect((await db.select().from(instructor_applications))[0].status).toBe("withdrawn");
  });

  it("a withdrawal after the team answered says so, and does not change the answer", async () => {
    const id = await seedUser();
    await post(id, form());
    memory.raw.exec(`UPDATE instructor_applications SET status = 'declined', note = 'No.' WHERE user_id = ${id}`);
    const res = (await post(id, { intent: "withdraw" })) as Response;
    expect(res.headers.get("Location")).toBe("/account?notice=withdraw_answered");
    expect((await db.select().from(instructor_applications))[0].status).toBe("declined");
  });

  it("a second withdrawal of a withdrawn application goes back silently", async () => {
    const id = await seedUser();
    await post(id, form());
    await post(id, { intent: "withdraw" });
    const res = (await post(id, { intent: "withdraw" })) as Response;
    expect(res.headers.get("Location")).toBe("/account");
  });

  it("one person cannot withdraw another's application", async () => {
    const a = await seedUser();
    const b = await seedUser();
    await post(a, form());
    await post(b, { intent: "withdraw" });
    expect((await db.select().from(instructor_applications))[0].status).toBe("waiting");
  });
});

describe("/apply loader", () => {
  const load = (userId: number, access = false) =>
    loader({
      request: new Request("https://compositor.example/apply"),
      context: context(userId, {}, access),
      params: {},
    } as never) as Promise<Record<string, any>>;

  it("fills the form from the account's name and address only", async () => {
    const id = await seedUser();
    const data = await load(id);
    expect(data.mode).toBe("form");
    expect(data.defaults).toEqual({ name: "Tester Name", email: "held@example.org" });
  });

  it("shows a waiting application read-only", async () => {
    const id = await seedUser();
    await post(id, form());
    const data = await load(id);
    expect(data.mode).toBe("view");
    expect(data.application).toMatchObject({ name: "Ana Pérez", email: EMAIL });
  });

  it("sends a person who has access back to their account", async () => {
    const id = await seedUser();
    await expect(load(id, true)).rejects.toMatchObject({ status: 302 });
  });
});
