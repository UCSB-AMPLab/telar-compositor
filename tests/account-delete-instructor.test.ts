/**
 * The `/account` `delete-account` action's race-guard EXISTS check must
 * exclude instructor rows: an uncorrected instructor row
 * would block a solo student from deleting their account while
 * remove-member refuses to remove the instructor.
 *
 * Run against a real D1 database (via `createMemoryD1`), with the real
 * `deleteProjectCascade` — the point being verified is that account
 * deletion actually succeeds end-to-end for this scenario, not that a
 * mock was called.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";

import * as schema from "~/db/schema";
import { users, projects, project_members } from "~/db/schema";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";

vi.mock("~/middleware/auth.server", () => ({
  userContext: Symbol("userContext"),
}));

vi.mock("~/i18n/i18next.server", () => ({
  getLocale: vi.fn(async () => "en"),
}));

vi.mock("~/lib/crypto.server", () => ({
  decrypt: vi.fn(async () => "decrypted-token"),
}));

vi.mock("~/lib/github.server", () => ({
  listUserInstallations: vi.fn(async () => ({ installations: [] })),
}));

import { action } from "~/routes/_app.account";

let memory: MemoryD1;
let db: ReturnType<typeof drizzle<typeof schema>>;

const HOUR = 60 * 60 * 1000;
const future = () => new Date(Date.now() + 48 * HOUR).toISOString();

let nextUser = 0;
async function seedUser(): Promise<number> {
  nextUser += 1;
  const rows = await db
    .insert(users)
    .values({
      github_id: 8000 + nextUser,
      github_login: `user${nextUser}`,
      encrypted_access_token: "enc",
      encrypted_refresh_token: "enc",
      access_token_expires_at: future(),
      refresh_token_expires_at: future(),
    })
    .returning({ id: users.id });
  return rows[0].id;
}

async function seedProject(ownerId: number): Promise<number> {
  const rows = await db
    .insert(projects)
    .values({
      user_id: ownerId,
      github_repo_full_name: `owner/site-${ownerId}`,
      installation_id: 1,
    })
    .returning({ id: projects.id });
  await db.insert(project_members).values({
    project_id: rows[0].id,
    user_id: ownerId,
    role: "convenor",
    joined_at: new Date().toISOString(),
  });
  return rows[0].id;
}

async function addMember(
  projectId: number,
  userId: number,
  role: "collaborator" | "instructor",
) {
  await db.insert(project_members).values({
    project_id: projectId,
    user_id: userId,
    role,
    joined_at: new Date().toISOString(),
  });
}

function post(userId: number, fields: Record<string, string>) {
  const form = new URLSearchParams(fields);
  const env = {
    DB: asD1(memory),
    SESSION_SECRET: "test-session-secret",
    ENCRYPTION_KEY: "test-encryption-key",
    GITHUB_APP_SLUG: "test-app",
  };
  return action({
    request: new Request("https://compositor.telar.org/account", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    }),
    context: {
      get: () => ({
        id: userId,
        encrypted_access_token: "enc",
        created_at: null,
      }),
      cloudflare: { env },
    },
    params: {},
  } as never);
}

beforeEach(async () => {
  memory = createMemoryD1();
  db = drizzle(asD1(memory), { schema });
});

afterEach(() => {
  memory.close();
});

describe("delete-account: a solo student with an instructor row on their site", () => {
  it("can delete their account — the race-guard's EXISTS check excludes instructor rows", async () => {
    const student = await seedUser();
    const site = await seedProject(student);
    const instructor = await seedUser();
    await addMember(site, instructor, "instructor");

    const res = await post(student, { intent: "delete-account" });

    // Happy path redirects (a Response), not the { ok: false,
    // error: "convened_projects_exist" } race-guard refusal.
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(302);
    expect((res as Response).headers.get("Location")).toBe(
      "/signin?reason=account_deleted",
    );

    // The user row is actually gone.
    // The row stays as a tombstone that keeps the name on their work.
    const remaining = await db.select().from(users).where(eq(users.id, student));
    expect(remaining[0].deleted_at).not.toBeNull();
    expect(remaining[0].github_id).toBe(-student);
  });

  it("is still blocked when the site ALSO carries a real collaborator (the gate itself is not disabled)", async () => {
    const convenor = await seedUser();
    const site = await seedProject(convenor);
    await addMember(site, await seedUser(), "collaborator");
    await addMember(site, await seedUser(), "instructor");

    const res = (await post(convenor, { intent: "delete-account" })) as {
      ok: boolean;
      error: string;
    };

    expect(res.ok).toBe(false);
    expect(res.error).toBe("convened_projects_exist");

    // The user row survives — the gate actually held.
    const remaining = await db.select().from(users).where(eq(users.id, convenor));
    expect(remaining).toHaveLength(1);
  });
});

describe("delete-account: applications for instructor access", () => {
  it("a deleted account takes its applications with it", async () => {
    const person = await seedUser();
    const other = await seedUser();
    const now = new Date().toISOString();
    for (const [userId, status] of [
      [person, "withdrawn"],
      [person, "waiting"],
      [other, "waiting"],
    ] as const) {
      await db.insert(schema.instructor_applications).values({
        user_id: userId,
        name: "Applicant",
        email: "applicant@example.org",
        plan: "A seminar.",
        language: "en",
        status,
        created_at: now,
      });
    }

    const res = await post(person, { intent: "delete-account" });
    expect((res as Response).status).toBe(302);

    // The row stays as a tombstone, so the cascade never fires; the
    // applications are gone because the action deletes them.
    const tomb = await db.select().from(users).where(eq(users.id, person));
    expect(tomb[0].deleted_at).not.toBeNull();
    const mine = await db
      .select()
      .from(schema.instructor_applications)
      .where(eq(schema.instructor_applications.user_id, person));
    expect(mine).toHaveLength(0);
    const theirs = await db
      .select()
      .from(schema.instructor_applications)
      .where(eq(schema.instructor_applications.user_id, other));
    expect(theirs).toHaveLength(1);
  });
});

describe("delete-account: the request from telar.org the access answered", () => {
  const given = (administrator: number, subject: number, requestRef: string | null, action = "access_given") =>
    memory.raw
      .prepare("INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, request_ref, created_at) VALUES (?, ?, 'user', ?, 'done', ?, '2026-05-01T00:00:00Z')")
      .run(administrator, action, String(subject), requestRef);
  const entries = () =>
    memory.raw.prepare("SELECT subject_ref, action, request_ref, created_at FROM admin_actions ORDER BY id").all() as Array<{
      subject_ref: string; action: string; request_ref: string | null; created_at: string;
    }>;

  it("clears the reference on that account's entry, keeps the entry, and leaves another account's alone", async () => {
    const admin = await seedUser();
    const person = await seedUser();
    const other = await seedUser();
    given(admin, person, "telar:abc");
    given(admin, other, "telar:def");

    expect(((await post(person, { intent: "delete-account" })) as Response).status).toBe(302);

    expect(entries()).toEqual([
      { subject_ref: String(person), action: "access_given", request_ref: null, created_at: "2026-05-01T00:00:00Z" },
      { subject_ref: String(other), action: "access_given", request_ref: "telar:def", created_at: "2026-05-01T00:00:00Z" },
    ]);
  });

  it("leaves other entries about the account as they are", async () => {
    const admin = await seedUser();
    const person = await seedUser();
    given(admin, person, "r1", "access_removed");
    expect(((await post(person, { intent: "delete-account" })) as Response).status).toBe(302);
    expect(entries()).toMatchObject([{ action: "access_removed", request_ref: "r1" }]);
  });
});
