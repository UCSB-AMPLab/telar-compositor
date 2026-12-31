/**
 * Applications for instructor access, against the real schema in memory:
 * what is stored, the one-waiting rule and the two tabs that test it, the
 * statement that closes a waiting application when access is given another
 * way, and the notice the team receives.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";

import * as schema from "~/db/schema";
import { users, instructor_applications } from "~/db/schema";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";
import { isD1Overload } from "~/lib/d1-overload";
import {
  submitApplication,
  withdrawApplication,
  latestApplication,
  closeWaitingAsApproved,
  decideApplication,
  accessRemovedSince,
  applicationNotice,
  validateApplication,
  type ApplicationInput,
} from "~/lib/applications.server";
import { NOT_ADMINISTRATOR } from "~/lib/admin-record.server";
import { LIMITS } from "~/lib/application-limits";
import { NOTE_LIMIT } from "~/lib/note-limit";

let memory: MemoryD1;
let db: ReturnType<typeof drizzle<typeof schema>>;

const future = () => new Date(Date.now() + 48 * 3600 * 1000).toISOString();
let nextUser = 0;
async function seedUser(courseAccess = false): Promise<number> {
  nextUser += 1;
  const rows = await db
    .insert(users)
    .values({
      github_id: 9000 + nextUser,
      github_login: `applicant${nextUser}`,
      encrypted_access_token: "enc",
      encrypted_refresh_token: "enc",
      access_token_expires_at: future(),
      refresh_token_expires_at: future(),
      course_access: courseAccess,
    })
    .returning({ id: users.id });
  return rows[0].id;
}

const input = (over: Partial<ApplicationInput> = {}): ApplicationInput => ({
  name: "Ana Pérez",
  email: "ana@example.org",
  institution: "Universidad Ejemplo",
  plan: "A seminar on maps, with twelve students.",
  starts: "February",
  language: "en",
  ...over,
});

beforeEach(() => {
  memory = createMemoryD1();
  db = drizzle(asD1(memory), { schema });
});
afterEach(() => memory.close());

describe("submitApplication", () => {
  it("stores a waiting application and trims what was typed", async () => {
    const id = await seedUser();
    const out = await submitApplication(db, id, input({ name: "  Ana Pérez  ", institution: "", starts: "" }));
    expect(out.ok).toBe(true);
    const row = await latestApplication(db, id);
    expect(row).toMatchObject({
      user_id: id,
      name: "Ana Pérez",
      institution: null,
      starts: null,
      status: "waiting",
      language: "en",
    });
  });

  it("marks an application sent again within a day of a withdrawal, and only that one", async () => {
    const id = await seedUser();
    const first = await submitApplication(db, id, input());
    expect(first).toEqual({ ok: true, id: expect.any(Number), repeat: false });
    await withdrawApplication(db, id);
    expect(await submitApplication(db, id, input())).toEqual({ ok: true, id: expect.any(Number), repeat: true });
    await withdrawApplication(db, id);
    memory.raw.exec(`UPDATE instructor_applications SET created_at = '${new Date(Date.now() - 25 * 3600 * 1000).toISOString()}'`);
    expect(await submitApplication(db, id, input())).toEqual({ ok: true, id: expect.any(Number), repeat: false });
  });

  it("a second application while one waits is refused", async () => {
    const id = await seedUser();
    await submitApplication(db, id, input());
    const again = await submitApplication(db, id, input({ name: "Other" }));
    expect(again).toEqual({ ok: false, reason: "already_waiting" });
    const rows = await db.select().from(instructor_applications).where(eq(instructor_applications.user_id, id));
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Ana Pérez");
  });

  it("two tabs submitting at once leave one waiting application, and the second is told so", async () => {
    const id = await seedUser();
    const [a, b] = await Promise.all([
      submitApplication(db, id, input({ name: "First tab" })),
      submitApplication(db, id, input({ name: "Second tab" })),
    ]);
    const results = [a, b];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "already_waiting" }]);
    const rows = await db.select().from(instructor_applications).where(eq(instructor_applications.user_id, id));
    expect(rows).toHaveLength(1);
  });

  it("a person who already has access is not given a waiting application", async () => {
    const id = await seedUser(true);
    expect(await submitApplication(db, id, input())).toEqual({ ok: false, reason: "has_access" });
    expect(await latestApplication(db, id)).toBeNull();
  });

  it("a deleted account is not given a waiting application", async () => {
    const id = await seedUser();
    memory.raw.exec(`UPDATE users SET deleted_at = '2026-01-01T00:00:00Z' WHERE id = ${id}`);
    expect((await submitApplication(db, id, input())).ok).toBe(false);
    expect(await latestApplication(db, id)).toBeNull();
  });

  it("may be repeated after a withdrawal or a decline", async () => {
    const id = await seedUser();
    await submitApplication(db, id, input());
    expect(await withdrawApplication(db, id)).toBe(true);
    expect((await submitApplication(db, id, input())).ok).toBe(true);
    memory.raw.exec(`UPDATE instructor_applications SET status = 'declined' WHERE user_id = ${id}`);
    expect((await submitApplication(db, id, input())).ok).toBe(true);
  });

  it("stores nothing when a field is invalid, and names each field", async () => {
    const id = await seedUser();
    const out = await submitApplication(db, id, input({ name: " ", email: "not an email", plan: "" }));
    expect(out).toEqual({ ok: false, errors: { name: "required", email: "invalid", plan: "required" } });
    expect(await latestApplication(db, id)).toBeNull();
  });
});

describe("validateApplication limits", () => {
  it("allows each limit exactly and refuses one more", () => {
    const at = input({
      name: "n".repeat(LIMITS.name),
      email: `${"a".repeat(LIMITS.email - 12)}@example.org`,
      institution: "i".repeat(LIMITS.institution),
      plan: "p".repeat(LIMITS.plan),
      starts: "s".repeat(LIMITS.starts),
    });
    expect(validateApplication(at)).toEqual({});
    expect(
      validateApplication({
        ...at,
        name: at.name + "n",
        institution: at.institution + "i",
        plan: at.plan + "p",
        starts: at.starts + "s",
        email: `${at.email}x`.replace("@", "a@").padEnd(LIMITS.email + 1, "x"),
      }),
    ).toEqual({ name: "too_long", institution: "too_long", plan: "too_long", starts: "too_long", email: "too_long" });
  });

  it("requires the plan to have at least one character", () => {
    expect(validateApplication(input({ plan: "x" }))).toEqual({});
    expect(validateApplication(input({ plan: "   " }))).toEqual({ plan: "required" });
  });
});

describe("withdrawApplication and latestApplication", () => {
  it("withdraws only a waiting application", async () => {
    const id = await seedUser();
    expect(await withdrawApplication(db, id)).toBe(false);
    await submitApplication(db, id, input());
    expect(await withdrawApplication(db, id)).toBe(true);
    expect((await latestApplication(db, id))?.status).toBe("withdrawn");
    expect(await withdrawApplication(db, id)).toBe(false);
  });

  it("answers the most recent application", async () => {
    const id = await seedUser();
    await submitApplication(db, id, input({ name: "Old" }));
    await withdrawApplication(db, id);
    await submitApplication(db, id, input({ name: "New" }));
    expect((await latestApplication(db, id))?.name).toBe("New");
  });
});

describe("closeWaitingAsApproved", () => {
  it("closes the person's waiting application as approved, naming who gave access", async () => {
    const person = await seedUser();
    const admin = await seedUser(true);
    await submitApplication(db, person, input());
    await closeWaitingAsApproved(db, person, admin);
    const row = await latestApplication(db, person);
    expect(row).toMatchObject({ status: "approved", decided_by: admin });
    expect(row?.decided_at).toBeTruthy();
  });

  it("leaves other people's applications and answered ones alone", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const admin = await seedUser(true);
    await submitApplication(db, a, input());
    await submitApplication(db, b, input());
    await withdrawApplication(db, a);
    await closeWaitingAsApproved(db, a, admin);
    expect((await latestApplication(db, a))?.status).toBe("withdrawn");
    expect((await latestApplication(db, b))?.status).toBe("waiting");
  });

  it("changes nothing when none is waiting", async () => {
    const person = await seedUser();
    const admin = await seedUser(true);
    await closeWaitingAsApproved(db, person, admin);
    expect(await latestApplication(db, person)).toBeNull();
  });
});

describe("applicationNotice", () => {
  const app = { id: 42, name: "Ana Pérez", institution: "Universidad Ejemplo" };

  it("has the name, the institution, and /r/application/<id>", () => {
    const text = applicationNotice(app, "https://compositor.example");
    expect(text).toContain("Ana Pérez");
    expect(text).toContain("Universidad Ejemplo");
    expect(text).toContain("https://compositor.example/r/application/42");
  });

  it("has no link without the Compositor's address, and no institution when none was given", () => {
    const text = applicationNotice({ id: 42, name: "Ana", institution: null });
    expect(text).not.toContain("/r/application");
    expect(text).not.toContain("http");
    expect(text).toBe("New application for instructor access from Ana.");
  });

  it("escapes &, <, > in what people typed", () => {
    const text = applicationNotice({ id: 1, name: "A & <B>", institution: "C > D <!channel>" }, "https://c.example/");
    expect(text).toContain("A &amp; &lt;B&gt;");
    expect(text).toContain("C &gt; D &lt;!channel&gt;");
    expect(text).not.toContain("<B>");
    expect(text).not.toContain("<!channel>");
    expect(text).toContain("https://c.example/r/application/1");
  });

  it("keeps a name on one line", () => {
    expect(applicationNotice({ id: 1, name: "A\n\nB" })).toContain("from A B.");
  });
});

describe("decideApplication", () => {
  const entries = () =>
    memory.raw.prepare("SELECT * FROM admin_actions ORDER BY id").all() as Array<Record<string, unknown>>;
  const access = (id: number) =>
    (memory.raw.prepare("SELECT course_access FROM users WHERE id = ?").get(id) as { course_access: number }).course_access;

  async function admin(): Promise<number> {
    const id = await seedUser();
    memory.raw.exec(`UPDATE users SET admin_since = '2026-01-01' WHERE id = ${id}`);
    return id;
  }
  async function waitingFor(): Promise<{ person: number; id: number }> {
    const person = await seedUser();
    const out = await submitApplication(db, person, input());
    if (!out.ok) throw new Error("not stored");
    return { person, id: out.id };
  }

  it("approving sets course_access, closes it, and writes the entry in one batch", async () => {
    const a = await admin();
    const { person, id } = await waitingFor();
    expect(await decideApplication(db, { adminId: a, id, decision: "approved", note: "  Welcome. " })).toEqual({ ok: true });
    expect(access(person)).toBe(1);
    expect(await latestApplication(db, person)).toMatchObject({ status: "approved", decided_by: a, note: "Welcome." });
    expect(entries()).toMatchObject([
      { administrator_id: a, action: "application_approved", subject_type: "application", subject_ref: String(id), outcome: "done" },
    ]);
  });

  it("an approval may carry no note", async () => {
    const a = await admin();
    const { id } = await waitingFor();
    expect(await decideApplication(db, { adminId: a, id, decision: "approved" })).toEqual({ ok: true });
    expect((await db.select().from(instructor_applications))[0].note).toBeNull();
  });

  it("declining without a note is refused, and changes nothing", async () => {
    const a = await admin();
    const { person, id } = await waitingFor();
    for (const note of [undefined, "", "   "]) {
      expect(await decideApplication(db, { adminId: a, id, decision: "declined", note })).toEqual({ ok: false, reason: "note_required" });
    }
    expect((await latestApplication(db, person))?.status).toBe("waiting");
    expect(entries()).toHaveLength(0);
  });

  it("declining stores the note and the entry, and gives no access", async () => {
    const a = await admin();
    const { person, id } = await waitingFor();
    expect(await decideApplication(db, { adminId: a, id, decision: "declined", note: "Not this term." })).toEqual({ ok: true });
    expect(await latestApplication(db, person)).toMatchObject({ status: "declined", note: "Not this term.", decided_by: a });
    expect(access(person)).toBe(0);
    expect(entries()).toMatchObject([{ action: "application_declined", subject_ref: String(id) }]);
  });

  it("a decision on an answered application names who answered and changes nothing", async () => {
    const first = await admin();
    const second = await admin();
    const { person, id } = await waitingFor();
    await decideApplication(db, { adminId: first, id, decision: "declined", note: "No." });
    const late = await decideApplication(db, { adminId: second, id, decision: "approved" });
    expect(late).toEqual({ ok: false, reason: "not_waiting", status: "declined", decidedBy: first });
    expect(access(person)).toBe(0);
    expect(await latestApplication(db, person)).toMatchObject({ status: "declined", decided_by: first, note: "No." });
    expect(entries()).toHaveLength(1);
  });

  it("of two administrators answering at once, one applies and the other changes no access", async () => {
    const first = await admin();
    const second = await admin();
    const { person, id } = await waitingFor();
    const [x, y] = await Promise.all([
      decideApplication(db, { adminId: first, id, decision: "declined", note: "No." }),
      decideApplication(db, { adminId: second, id, decision: "approved" }),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect(entries()).toHaveLength(1);
    const status = (await latestApplication(db, person))?.status;
    expect(access(person)).toBe(status === "approved" ? 1 : 0);
  });

  it("a withdrawn application cannot be approved", async () => {
    const a = await admin();
    const { person, id } = await waitingFor();
    await withdrawApplication(db, person);
    expect(await decideApplication(db, { adminId: a, id, decision: "approved" })).toEqual({ ok: false, reason: "not_waiting", status: "withdrawn" });
    expect(access(person)).toBe(0);
    expect(entries()).toHaveLength(0);
  });

  it("a person deleted before the decision gets no access and leaves no entry", async () => {
    const a = await admin();
    const { person, id } = await waitingFor();
    memory.raw.exec(`UPDATE users SET deleted_at = '2026-01-02T00:00:00Z' WHERE id = ${person}`);
    expect(await decideApplication(db, { adminId: a, id, decision: "approved" })).toEqual({ ok: false, reason: "not_found" });
    expect(access(person)).toBe(0);
    expect(entries()).toHaveLength(0);
    expect((await latestApplication(db, person))?.status).toBe("waiting");
  });

  it("an application that is gone answers not found", async () => {
    const a = await admin();
    expect(await decideApplication(db, { adminId: a, id: 999, decision: "approved" })).toEqual({ ok: false, reason: "not_found" });
    expect(entries()).toHaveLength(0);
  });

  it("refuses someone who is not an administrator, and changes nothing", async () => {
    const plain = await seedUser();
    const { person, id } = await waitingFor();
    await expect(decideApplication(db, { adminId: plain, id, decision: "approved" })).rejects.toThrow();
    expect(access(person)).toBe(0);
    expect((await latestApplication(db, person))?.status).toBe("waiting");
    expect(entries()).toHaveLength(0);
  });

  it("tells a removed administrator nothing about an answered application, whatever the note", async () => {
    const [removed, other] = [await admin(), await admin()];
    const { id } = await waitingFor();
    await decideApplication(db, { adminId: other, id, decision: "declined", note: "No." });
    memory.raw.exec(`UPDATE users SET admin_since = NULL WHERE id = ${removed}`);
    for (const note of ["", "x".repeat(NOTE_LIMIT + 1), "Fine."]) {
      await expect(decideApplication(db, { adminId: removed, id, decision: "declined", note })).rejects.toThrow(NOT_ADMINISTRATOR);
    }
  });
});

describe("a failed write", () => {
  const SECRET_EMAIL = "secret.person@example.org";
  const SECRET_PLAN = "A secret plan sentence.";

  function leaks(err: unknown): string[] {
    const e = err as Error;
    const where: string[] = [];
    if (/secret/i.test(e.message)) where.push("message");
    if (e.cause !== undefined) where.push("cause");
    if (/secret/i.test(e.stack ?? "")) where.push("stack");
    return where;
  }

  it("submitApplication throws a fixed error with no cause, and the email and plan are not in it", async () => {
    const id = await seedUser();
    memory.raw.exec(
      "CREATE TRIGGER refuse_insert BEFORE INSERT ON instructor_applications BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    let caught: unknown;
    try {
      await submitApplication(db, id, input({ email: SECRET_EMAIL, plan: SECRET_PLAN }));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("The application could not be stored");
    expect(leaks(caught)).toEqual([]);
  });

  it("decideApplication throws a fixed error with no cause, and the note is not in it", async () => {
    const adminId = await seedUser();
    memory.raw.exec(`UPDATE users SET admin_since = '2026-01-01' WHERE id = ${adminId}`);
    const person = await seedUser();
    const out = await submitApplication(db, person, input());
    if (!out.ok) throw new Error("not stored");
    memory.raw.exec(
      "CREATE TRIGGER refuse_update BEFORE UPDATE ON instructor_applications BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    let caught: unknown;
    try {
      await decideApplication(db, { adminId, id: out.id, decision: "declined", note: "secret note" });
    } catch (err) {
      caught = err;
    }
    expect((caught as Error).message).toBe("The decision could not be stored");
    expect(leaks(caught)).toEqual([]);
  });

  it("submitApplication reports an overloaded database as one, without the email and plan", async () => {
    const id = await seedUser();
    memory.raw.exec(
      "CREATE TRIGGER refuse_insert BEFORE INSERT ON instructor_applications BEGIN SELECT RAISE(ABORT, 'D1_ERROR: D1 DB is overloaded. Requests queued for too long.'); END",
    );
    const caught = await submitApplication(db, id, input({ email: SECRET_EMAIL, plan: SECRET_PLAN })).catch((err: unknown) => err);
    expect(isD1Overload(caught)).toBe(true);
    expect((caught as Error).message).toBe("D1 DB is overloaded");
    expect(leaks(caught)).toEqual([]);
  });

  it("decideApplication reports an overloaded database as one, without the note", async () => {
    const adminId = await seedUser();
    memory.raw.exec(`UPDATE users SET admin_since = '2026-01-01' WHERE id = ${adminId}`);
    const out = await submitApplication(db, await seedUser(), input());
    if (!out.ok) throw new Error("not stored");
    memory.raw.exec(
      "CREATE TRIGGER refuse_update BEFORE UPDATE ON instructor_applications BEGIN SELECT RAISE(ABORT, 'D1_ERROR: D1 DB is overloaded. Requests queued for too long.'); END",
    );
    const caught = await decideApplication(db, { adminId, id: out.id, decision: "declined", note: "secret note" }).catch((err: unknown) => err);
    expect(isD1Overload(caught)).toBe(true);
    expect((caught as Error).message).toBe("D1 DB is overloaded");
    expect(leaks(caught)).toEqual([]);
  });
});

describe("limits count characters", () => {
  it("counts a character outside the basic plane once", () => {
    const emoji = "\u{1F600}";
    expect(validateApplication(input({ name: emoji.repeat(LIMITS.name) }))).toEqual({});
    expect(validateApplication(input({ name: emoji.repeat(LIMITS.name + 1) }))).toEqual({ name: "too_long" });
  });
});

describe("decideApplication checks its input at run time", () => {
  async function setup() {
    const adminId = await seedUser();
    memory.raw.exec(`UPDATE users SET admin_since = '2026-01-01' WHERE id = ${adminId}`);
    const person = await seedUser();
    const out = await submitApplication(db, person, input());
    if (!out.ok) throw new Error("not stored");
    return { adminId, person, id: out.id };
  }

  it("refuses a note over the limit, counted in characters, and changes nothing", async () => {
    const { adminId, person, id } = await setup();
    const over = await decideApplication(db, { adminId, id, decision: "declined", note: "\u{1F600}".repeat(NOTE_LIMIT + 1) });
    expect(over).toEqual({ ok: false, reason: "note_too_long" });
    expect((await latestApplication(db, person))?.status).toBe("waiting");
    expect(await decideApplication(db, { adminId, id, decision: "declined", note: "\u{1F600}".repeat(NOTE_LIMIT) })).toEqual({ ok: true });
  });

  it("refuses a decision that is neither approved nor declined", async () => {
    const { adminId, person, id } = await setup();
    for (const decision of ["withdrawn", "waiting", "", undefined, "APPROVED"]) {
      expect(await decideApplication(db, { adminId, id, decision: decision as never, note: "x" })).toEqual({ ok: false, reason: "invalid_decision" });
    }
    expect((await latestApplication(db, person))?.status).toBe("waiting");
    expect(memory.raw.prepare("SELECT COUNT(*) AS n FROM admin_actions").get()).toEqual({ n: 0 });
  });
});

describe("accessRemovedSince", () => {
  it("is true only for a removal of this person's access later than the date", async () => {
    const person = await seedUser();
    const other = await seedUser();
    const admin = await seedUser();
    const entry = (action: string, ref: number, at: string) =>
      memory.raw.exec(
        `INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, created_at) VALUES (${admin}, '${action}', 'user', '${ref}', 'done', '${at}')`,
      );
    expect(await accessRemovedSince(db, person, "2026-03-01T00:00:00.000Z")).toBe(false);
    entry("access_removed", person, "2026-02-01T00:00:00.000Z");
    entry("access_given", person, "2026-04-01T00:00:00.000Z");
    entry("access_removed", other, "2026-05-01T00:00:00.000Z");
    expect(await accessRemovedSince(db, person, "2026-03-01T00:00:00.000Z")).toBe(false);
    entry("access_removed", person, "2026-06-01T00:00:00.000Z");
    expect(await accessRemovedSince(db, person, "2026-03-01T00:00:00.000Z")).toBe(true);
  });
});
