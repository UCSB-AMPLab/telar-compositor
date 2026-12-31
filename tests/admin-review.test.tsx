// @vitest-environment jsdom

/**
 * To review and one request, against the real schema in memory: the list, its
 * order and its pages, the merge of sources, the page of one application, the
 * answers an administrator gives (read through the route's own loader, action
 * and revalidation), the figures on the account card, and the mail link.
 *
 * @version v1.6.0-beta
 */

import type { ComponentProps } from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, RouterProvider, createMemoryRouter, useActionData, useLoaderData } from "react-router";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";

import * as schema from "~/db/schema";
import { users, instructor_applications, admin_actions } from "~/db/schema";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";

vi.mock("~/i18n/i18next.server", () => ({ getLocale: vi.fn(async () => "en") }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
    i18n: { language: "en" },
  }),
}));

import { adminContext } from "~/middleware/admin.server";
import {
  PAGE_SIZE,
  countWaiting,
  listRequests,
  type RequestRow,
  type RequestSource,
  type RequestSourceReader,
} from "~/lib/requests.server";
import { applicationReader } from "~/lib/request-application.server";
import { listPeople, readPerson } from "~/lib/admin-lists.server";
import { NOTE_LIMIT, noteChars, normalizeNote } from "~/lib/note-limit";
import { mailLink } from "~/lib/mail-link";
import { AdminNav } from "~/components/layout/AdminNav";
import { ApplicationView, type ApplicationViewData } from "~/components/features/admin/ApplicationView";
import AdminReview, { loader as listLoader } from "~/routes/_admin.review";
import AdminRequest, * as pageRoute from "~/routes/_admin.review.$source.$id";
import { loader as layoutLoader } from "~/routes/_admin";

const { loader: pageLoader, action: pageAction } = pageRoute;

let memory: MemoryD1;
let db: ReturnType<typeof drizzle<typeof schema>>;

const future = () => new Date(Date.now() + 48 * 3600 * 1000).toISOString();

async function seedUser(over: Partial<typeof users.$inferInsert> = {}): Promise<number> {
  const rows = await db
    .insert(users)
    .values({
      github_id: Math.floor(Math.random() * 1e9),
      github_login: "person",
      encrypted_access_token: "enc",
      encrypted_refresh_token: "enc",
      access_token_expires_at: future(),
      refresh_token_expires_at: future(),
      ...over,
    })
    .returning({ id: users.id });
  return rows[0].id;
}

const seedAdmin = (login: string, name: string | null = null) =>
  seedUser({ github_login: login, github_name: name, admin_since: "2026-01-01T00:00:00Z" });

async function seedApplication(
  userId: number,
  over: Partial<typeof instructor_applications.$inferInsert> = {},
): Promise<number> {
  const rows = await db
    .insert(instructor_applications)
    .values({
      user_id: userId,
      name: "Ana Pérez",
      email: "ana@example.org",
      institution: "Universidad Ejemplo",
      plan: "A course on maps.",
      language: "en",
      status: "waiting",
      created_at: "2026-12-01T10:00:00.000Z",
      ...over,
    })
    .returning({ id: instructor_applications.id });
  return rows[0].id;
}

function ctx(adminId: number | null) {
  const row = adminId
    ? { id: adminId, admin_since: "2026-01-01T00:00:00Z", admin_added_by: null, deleted_at: null }
    : null;
  return {
    get: (key: unknown) => (key === adminContext ? row : null),
    cloudflare: { env: { DB: asD1(memory) } },
  };
}

const page = (source: string, id: string | number) => ({ source, id: String(id) });
const call = (fn: unknown, args: Record<string, unknown>) => (fn as (a: unknown) => Promise<unknown>)(args);
const get = (path = "/admin/review") => new Request(`https://compositor.test${path}`);

function postForm(fields: Record<string, string>) {
  return new Request("https://compositor.test/admin/review/application/1", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

/** What an action throws as a redirect, or returns. */
async function answer(admin: number | null, id: number | string, fields: Record<string, string>, source = "application") {
  try {
    return await call(pageAction, { request: postForm(fields), context: ctx(admin), params: page(source, id) });
  } catch (r) {
    if (r instanceof Response && r.status === 302) return { redirected: r.headers.get("Location") };
    throw r;
  }
}

const gotAccess = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0].course_access;

/** The request's page in a data router that runs the route's loader, action and revalidation. */
function pageRouter(admin: number, address: string) {
  const c = ctx(admin);
  const Component = () => (
    <AdminRequest
      {...({ loaderData: useLoaderData(), actionData: useActionData() } as unknown as ComponentProps<typeof AdminRequest>)}
    />
  );
  return createMemoryRouter(
    [
      {
        path: "/admin/review/:source/:id",
        loader: (a: object) => call(pageLoader, { ...a, context: c }) as never,
        action: (a: object) => call(pageAction, { ...a, context: c }) as never,
        shouldRevalidate: pageRoute.shouldRevalidate as never,
        Component,
        ErrorBoundary: () => <p>the error page</p>,
      },
      { path: "/admin/review", element: <p>the list</p> },
    ],
    { initialEntries: [address] },
  );
}

function submit(router: ReturnType<typeof createMemoryRouter>, address: string, fields: Record<string, string>) {
  const formData = new FormData();
  for (const [k, v] of Object.entries(fields)) formData.set(k, v);
  return router.navigate(address, { formMethod: "post", formData });
}

/** The view in a data router, which it needs for the state of a submission. */
function renderView(application: ApplicationViewData, actionData?: ComponentProps<typeof ApplicationView>["actionData"]) {
  const router = createMemoryRouter(
    [{ path: "/", element: <ApplicationView application={application} actionData={actionData} />, action: () => null }],
    { initialEntries: ["/"] },
  );
  return render(<RouterProvider router={router} />);
}

const view = (over: Partial<ApplicationViewData> = {}): ApplicationViewData => ({
  status: "waiting",
  name: "Ana",
  email: "ana@example.org",
  institution: null,
  starts: null,
  plan: "p",
  received: "2 days ago",
  mail: "mailto:ana%40example.org?subject=x",
  account: { userId: 7, login: "ana", joined: null, sites: 0, lastEdited: null, suspended: false },
  decision: null,
  ...over,
});

beforeEach(() => {
  memory = createMemoryD1();
  db = drizzle(asD1(memory), { schema });
});

describe("the list", () => {
  it("lists waiting applications, newest first, with the first line of the plan", async () => {
    const a = await seedUser({ github_login: "older" });
    const b = await seedUser({ github_login: "newer" });
    await seedApplication(a, { created_at: "2026-12-01T10:00:00.000Z", plan: "\n  First line here\nSecond line" });
    await seedApplication(b, { created_at: "2026-12-05T10:00:00.000Z", plan: "Newer plan" });

    const { rows, telarOrg, waiting } = await listRequests(db, {}, "waiting");

    expect(rows.map((r) => r.from)).toEqual(["newer", "older"]);
    expect(rows[1].title).toBe("First line here");
    expect(rows[0]).toMatchObject({ source: "application", status: "waiting" });
    expect(telarOrg).toBe("absent");
    expect(waiting).toBe(2);
  });

  it("puts decided and withdrawn applications on the answered tab, not the waiting one", async () => {
    const [a, b, c] = [await seedUser({ github_login: "a" }), await seedUser({ github_login: "b" }), await seedUser({ github_login: "c" })];
    await seedApplication(a, { status: "approved" });
    await seedApplication(b, { status: "withdrawn" });
    await seedApplication(c, { status: "waiting" });

    expect((await listRequests(db, {}, "waiting")).rows.map((r) => r.from)).toEqual(["c"]);
    expect((await listRequests(db, {}, "answered")).rows.map((r) => r.from).sort()).toEqual(["a", "b"]);
    expect((await listRequests(db, {}, "answered")).waiting).toBe(1);
  });

  it("gives 50 rows to a page and every row once across pages, ties in date included", async () => {
    for (let i = 0; i < 120; i++) {
      const u = await seedUser({ github_login: `p${i}` });
      // Thirty applications share each of four dates.
      await seedApplication(u, { created_at: `2026-11-0${1 + Math.floor(i / 30)}T10:00:00.000Z`, plan: `plan ${i}` });
    }
    const seen: string[] = [];
    let page: string | null = null;
    const sizes: number[] = [];
    do {
      const got: Awaited<ReturnType<typeof listRequests>> = await listRequests(db, {}, "waiting", { page });
      sizes.push(got.rows.length);
      seen.push(...got.rows.map((r) => r.id));
      page = got.next;
    } while (page && sizes.length < 10);

    expect(sizes).toEqual([50, 50, 20]);
    expect(new Set(seen).size).toBe(120);
    const all = (await listRequests(db, {}, "waiting", { page: null })).rows;
    expect(seen.slice(0, 50)).toEqual(all.map((r) => r.id));
    // Newest date first, and within a date the newest id first.
    const rows = await db.select().from(instructor_applications);
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const keys = seen.map((id) => `${byId.get(id)!.created_at}|${String(byId.get(id)!.id).padStart(6, "0")}`);
    expect(keys).toEqual([...keys].sort().reverse());
  });

  it("ignores a page address that is not a cursor and starts from the first page", async () => {
    const u = await seedUser();
    await seedApplication(u);
    expect((await listRequests(db, {}, "waiting", { page: "1;DROP TABLE users" })).rows).toHaveLength(1);
    const admin = await seedAdmin("boss");
    const load = (query: string) => call(listLoader, { request: get(`/admin/review${query}`), context: ctx(admin), params: {} });
    expect(await load("?page=nonsense")).toMatchObject({ first: true });
    expect(await load(`?page=${encodeURIComponent("2026-12-01T10:00:00.000Z|application|9")}`)).toMatchObject({ first: false });
  });

  it("answers 404, and changes nothing, when the role was removed after the page was let through", async () => {
    const formerAdmin = await seedUser({ github_login: "former" });
    const person = await seedUser();
    const id = await seedApplication(person);
    await expect(answer(formerAdmin, id, { intent: "approve" })).rejects.toMatchObject({ status: 404 });
    expect(await gotAccess(person)).toBe(false);
  });

  describe("with more than one source", () => {
    const row = (source: RequestSource, id: string, receivedAt: string): RequestRow => ({
      source, id, title: `${source} ${id}`, from: "x", receivedAt, status: "waiting",
    });

    /** A reader over fixed rows that follows the contract: newest first, after the cursor. */
    function fake(source: RequestSource, rows: RequestRow[], opts: { unavailable?: boolean } = {}): RequestSourceReader {
      return {
        source,
        isId: () => true,
        async list(_db, _env, _tab, after, limit) {
          const ordered = [...rows].sort((x, y) => (x.receivedAt < y.receivedAt ? 1 : x.receivedAt > y.receivedAt ? -1 : y.id.localeCompare(x.id)));
          const wanted = ordered.filter((r) => {
            if (!after) return true;
            if (r.receivedAt !== after.receivedAt) return r.receivedAt < after.receivedAt;
            if (after.id !== null) return r.id.localeCompare(after.id) < 0;
            return after.sameDate;
          });
          return { rows: wanted.slice(0, limit), unavailable: opts.unavailable };
        },
        countWaiting: async () => rows.length,
        read: async () => null,
        act: async () => ({ data: null }),
      };
    }

    it("merges by date, then source, and pages through them without losing or repeating a row", async () => {
      const ours: RequestRow[] = [];
      const telar: RequestRow[] = [];
      const showcase: RequestRow[] = [];
      for (let i = 0; i < 60; i++) {
        const day = `2026-10-${String(10 + Math.floor(i / 3)).padStart(2, "0")}T09:00:00.000Z`;
        ours.push(row("application", String(1000 + i), day));
        telar.push(row("telar", `t${i}`, day));
        if (i % 2 === 0) showcase.push(row("showcase", `s${i}`, day));
      }
      const readers = { application: fake("application", ours), telar: fake("telar", telar), showcase: fake("showcase", showcase) };
      const seen: RequestRow[] = [];
      let cursor: string | null = null;
      do {
        const got: Awaited<ReturnType<typeof listRequests>> = await listRequests(db, {}, "waiting", { page: cursor, readers });
        expect(got.rows.length).toBeLessThanOrEqual(PAGE_SIZE);
        expect(got.telarOrg).toBe("ok");
        expect(got.waiting).toBe(60 + 60 + 30);
        seen.push(...got.rows);
        cursor = got.next;
      } while (cursor && seen.length < 1000);

      expect(seen).toHaveLength(150);
      expect(new Set(seen.map((r) => `${r.source}${r.id}`)).size).toBe(150);
      const rank = { application: 0, telar: 1, showcase: 2 } as const;
      for (let i = 1; i < seen.length; i++) {
        const [p, q] = [seen[i - 1], seen[i]];
        expect(p.receivedAt >= q.receivedAt).toBe(true);
        if (p.receivedAt === q.receivedAt) expect(rank[p.source] <= rank[q.source]).toBe(true);
      }
      const counts = countWaiting(db, {}, readers);
      expect([await counts.compositor, await counts.telarOrg]).toEqual([60, 90]);
    });

    it("says telar.org is unavailable when its reader does not answer, and absent when it has none", async () => {
      const readers = { application: fake("application", []), telar: fake("telar", [], { unavailable: true }) };
      expect((await listRequests(db, {}, "waiting", { readers })).telarOrg).toBe("unavailable");
      expect((await listRequests(db, {}, "waiting", { readers: { application: fake("application", []) } })).telarOrg).toBe("absent");
    });
  });

  it("is for administrators only and says nothing about telar.org while it is absent", async () => {
    await expect(call(listLoader, { request: get(), context: ctx(null), params: {} })).rejects.toMatchObject({ status: 404 });

    const admin = await seedAdmin("boss");
    const data = (await call(listLoader, { request: get(), context: ctx(admin), params: {} })) as { telarOrg: string; waiting: number };
    expect(data).toMatchObject({ telarOrg: "absent", waiting: 0 });
  });

  it("has a header row, and an Open link named for its request that stays at the right edge", async () => {
    const admin = await seedAdmin("boss");
    const u = await seedUser({ github_login: "ana" });
    await seedApplication(u, { plan: "Maps for a history course\nmore" });
    const c = ctx(admin);
    const Component = () => <AdminReview {...({ loaderData: useLoaderData() } as unknown as ComponentProps<typeof AdminReview>)} />;
    const router = createMemoryRouter(
      [{ path: "/admin/review", loader: (a: object) => call(listLoader, { ...a, context: c }) as never, Component }],
      { initialEntries: ["/admin/review"] },
    );
    render(<RouterProvider router={router} />);

    const headers = await screen.findAllByRole("columnheader");
    expect(headers.map((h) => h.textContent)).toEqual([
      "review.column_type", "review.column_request", "review.column_from", "review.column_received", "review.column_open",
    ]);
    const open = screen.getByRole("link", { name: /^review\.open_named .*Maps for a history course/ });
    expect(open.closest("td")!.className).toContain("sticky right-0");
    expect(open.getAttribute("href")).toMatch(/^\/admin\/review\/application\/\d+$/);
  });
});

describe("the count on the tab", () => {
  it("is read in the layout, and shown after the label only above 0", async () => {
    const admin = await seedAdmin("boss");
    for (let i = 0; i < 3; i++) await seedApplication(await seedUser({ github_login: `w${i}` }));
    await seedApplication(await seedUser({ github_login: "done" }), { status: "approved" });
    const data = (await call(layoutLoader, { request: get("/admin"), context: ctx(admin), params: {} })) as { waiting: number };
    expect(data.waiting).toBe(3);

    const { unmount } = render(<MemoryRouter><AdminNav counts={{ review: 3 }} /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /nav\.review/ }).textContent).toBe("nav.review(3)");
    unmount();
    render(<MemoryRouter><AdminNav counts={{ review: 0 }} /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /nav\.review/ }).textContent).toBe("nav.review");
    await expect(call(layoutLoader, { request: get("/admin"), context: ctx(null), params: {} })).rejects.toMatchObject({ status: 404 });
  });
});

describe("the page of one application", () => {
  it("shows a plan containing <img onerror> as text, with a direction that follows the text", () => {
    const plan = '<img src=x onerror="document.title=1">';
    const router = createMemoryRouter(
      [{ path: "/", element: <ApplicationView application={view({ plan, name: "علي", institution: "جامعة" })} />, action: () => null }],
      { initialEntries: ["/"] },
    );
    const { container } = render(<RouterProvider router={router} />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain(plan);
    expect(screen.getByRole("link", { name: /open_person/ }).getAttribute("href")).toBe("/admin/people/7");
    for (const text of [plan, "علي", "جامعة", "ana@example.org"]) {
      const holder = [...container.querySelectorAll("dd")].find((d) => d.textContent === text);
      expect(holder?.getAttribute("dir"), text).toBe("auto");
    }
    expect(container.querySelector("textarea")!.getAttribute("dir")).toBe("auto");
  });

  it("is 404 for an unknown id, a source with no reader, an id of the wrong form, and a name that is no source", async () => {
    const admin = await seedAdmin("boss");
    const user = await seedUser();
    const id = await seedApplication(user);
    for (const p of [page("application", 999), page("application", "abc"), page("application", `${id}x`), page("application", `${id}e0`), page("application", `0${id}`.replace("0", " ")), page("telar", id), page("showcase", id), page("x", id)]) {
      await expect(call(pageLoader, { request: get(), context: ctx(admin), params: p })).rejects.toMatchObject({ status: 404 });
    }
    await expect(answer(admin, id, { intent: "approve" }, "telar")).rejects.toMatchObject({ status: 404 });
    await expect(answer(admin, "abc", { intent: "approve" })).rejects.toMatchObject({ status: 404 });
  });

  it("is 404 for someone who is not an administrator, on the page and on the action", async () => {
    const user = await seedUser();
    const id = await seedApplication(user);
    await expect(call(pageLoader, { request: get(), context: ctx(null), params: page("application", id) })).rejects.toMatchObject({ status: 404 });
    await expect(answer(null, id, { intent: "approve" })).rejects.toMatchObject({ status: 404 });
    expect((await db.select().from(instructor_applications))[0].status).toBe("waiting");
  });

  it("approves, gives access, and then shows who answered, when, and the note", async () => {
    const admin = await seedAdmin("boss", "Beatriz Admin");
    const user = await seedUser({ github_login: "applicant" });
    const id = await seedApplication(user);

    expect(await answer(admin, id, { intent: "approve", note: "Welcome." })).toEqual({ redirected: `/admin/review/application/${id}` });
    expect(await gotAccess(user)).toBe(true);
    const data = (await call(pageLoader, { request: get(), context: ctx(admin), params: page("application", id) })) as {
      request: ApplicationViewData;
    };
    expect(data.request.status).toBe("approved");
    expect(data.request.decision).toMatchObject({ status: "approved", by: { name: "Beatriz Admin", deleted: false }, note: "Welcome." });
    expect(data.request.decision?.at).toMatch(/\d{4}/);
  });

  it("marks an applicant whose account is suspended, who can still be approved", async () => {
    const admin = await seedAdmin("boss");
    const user = await seedUser();
    const id = await seedApplication(user);
    const read = async () => ((await call(pageLoader, { request: get(), context: ctx(admin), params: page("application", id) })) as { request: ApplicationViewData }).request;

    const live = renderView(await read());
    expect(screen.queryByText("access.suspended")).toBeNull();
    live.unmount();

    await db.update(users).set({ suspended_at: "2026-12-20T00:00:00.000Z", suspension_reason: "Reported as stolen" }).where(eq(users.id, user));
    const suspended = await read();
    renderView(suspended);
    expect(screen.getByText("access.suspended").closest("dd")!.textContent).toBe(`${suspended.name}access.suspended`);
    expect(JSON.stringify(suspended)).not.toContain("Reported as stolen");

    expect(await answer(admin, id, { intent: "approve", note: "" })).toEqual({ redirected: `/admin/review/application/${id}` });
    expect(await gotAccess(user)).toBe(true);
  });

  it("declines only with a note, and keeps what was typed", async () => {
    const admin = await seedAdmin("boss");
    const user = await seedUser();
    const id = await seedApplication(user);

    expect(await answer(admin, id, { intent: "decline", note: "   " })).toEqual({ error: "note_required", note: "   " });
    expect((await db.select().from(instructor_applications))[0].status).toBe("waiting");

    expect(await answer(admin, id, { intent: "decline", note: "Not this term." })).toEqual({ redirected: `/admin/review/application/${id}` });
    expect((await db.select().from(instructor_applications))[0]).toMatchObject({ status: "declined", note: "Not this term." });
    expect(await gotAccess(user)).toBe(false);
  });

  it("a second answer shows who answered first, and keeps the second note", async () => {
    const first = await seedAdmin("first", "Primera Admin");
    const second = await seedAdmin("second", "Segundo Admin");
    const user = await seedUser();
    const id = await seedApplication(user);
    await answer(first, id, { intent: "decline", note: "No." });
    const entries = (await db.select().from(admin_actions)).length;

    const late = (await answer(second, id, { intent: "approve", note: "Yes." })) as {
      error: string; note: string; decision: { status: string; by: { name: string } };
    };

    expect(late).toMatchObject({ error: "already", note: "Yes.", decision: { status: "declined", by: { name: "Primera Admin" } } });
    expect((await db.select().from(instructor_applications))[0]).toMatchObject({ status: "declined", note: "No." });
    expect(await gotAccess(user)).toBe(false);
    expect((await db.select().from(admin_actions)).length).toBe(entries);
  });

  it("is 404 for a removed administrator who answers late, whatever the note, and the answer is not shown", async () => {
    const [removed, other] = [await seedAdmin("removed"), await seedAdmin("other")];
    const id = await seedApplication(await seedUser());
    await answer(other, id, { intent: "decline", note: "No." });
    const role = (since: string | null) => db.update(users).set({ admin_since: since }).where(eq(users.id, removed));
    await role(null);
    for (const note of ["", "x".repeat(NOTE_LIMIT + 1), "Fine."]) {
      await expect(answer(removed, id, { intent: "decline", note })).rejects.toMatchObject({ status: 404 });
    }

    // Removed while the answer is being read, after the decision was refused.
    await role("2026-01-01T00:00:00Z");
    const prepare = memory.prepare;
    let removals = 0;
    memory.prepare = (text) => {
      if (/^select "github_name"/i.test(text)) {
        removals += 1;
        memory.raw.exec(`UPDATE users SET admin_since = NULL WHERE id = ${removed}`);
      }
      return prepare(text);
    };
    await expect(answer(removed, id, { intent: "decline", note: "" })).rejects.toMatchObject({ status: 404 });
    expect(removals).toBe(1);
  });

  it("names an administrator whose account was deleted as a deleted account, in both places", async () => {
    const gone = await seedAdmin("gone", "Name That Must Not Show");
    const second = await seedAdmin("second");
    const id = await seedApplication(await seedUser());
    await answer(gone, id, { intent: "decline", note: "No." });
    await db.update(users).set({ deleted_at: "2026-12-10T00:00:00.000Z" }).where(eq(users.id, gone));

    const late = (await answer(second, id, { intent: "approve" })) as { decision: { by: unknown } };
    expect(late.decision.by).toEqual({ name: null, deleted: true });
    const data = (await call(pageLoader, { request: get(), context: ctx(second), params: page("application", id) })) as { request: ApplicationViewData };
    expect(data.request.decision?.by).toEqual({ name: null, deleted: true });
    expect(JSON.stringify(data)).not.toContain("Name That Must Not Show");

    renderView(data.request, { error: "already", decision: data.request.decision!, note: "" });
    expect(document.body.textContent).toContain("lists.deleted_account");
    expect(document.body.textContent).not.toContain("Name That Must Not Show");
    expect(document.body.textContent?.match(/lists\.deleted_account/g)).toHaveLength(2);
  });

  it("keeps a withdrawn application readable and answers a late decision with data", async () => {
    const admin = await seedAdmin("boss");
    const user = await seedUser();
    const id = await seedApplication(user, { status: "withdrawn" });

    const data = (await call(pageLoader, { request: get(), context: ctx(admin), params: page("application", id) })) as { request: ApplicationViewData };
    expect(data.request.status).toBe("withdrawn");
    expect(data.request.decision).toMatchObject({ status: "withdrawn", by: null });

    const late = (await answer(admin, id, { intent: "approve", note: "x" })) as { error: string; decision: { by: unknown } };
    expect(late.error).toBe("already");
    expect(late.decision.by).toBeNull();
    expect(await gotAccess(user)).toBe(false);
  });
});

describe("the answer and the page read again", () => {
  it("shows that the application is gone, and what was typed, after the route reads the page again", async () => {
    const admin = await seedAdmin("boss");
    const user = await seedUser();
    const id = await seedApplication(user);
    const address = `/admin/review/application/${id}`;
    const router = pageRouter(admin, address);
    render(<RouterProvider router={router} />);
    await screen.findByRole("button", { name: "review.application.approve" });

    await db.update(users).set({ deleted_at: "2026-12-10T00:00:00.000Z" }).where(eq(users.id, user));
    await submit(router, address, { intent: "decline", note: "Not this term." });

    await screen.findByText(/review\.application\.gone/);
    expect(router.state.errors).toBeNull();
    expect(screen.queryByText("the error page")).toBeNull();
    expect(document.body.textContent).toContain("Not this term.");
    expect(screen.queryByRole("button", { name: "review.application.approve" })).toBeNull();
  });

  it("shows who answered first, and what was typed, on the page that is read again", async () => {
    const first = await seedAdmin("first", "Primera Admin");
    const second = await seedAdmin("second");
    const id = await seedApplication(await seedUser());
    const address = `/admin/review/application/${id}`;
    const router = pageRouter(second, address);
    render(<RouterProvider router={router} />);
    await screen.findByRole("button", { name: "review.application.approve" });

    await answer(first, id, { intent: "decline", note: "No." });
    await submit(router, address, { intent: "approve", note: "Line one\r\nLine two" });

    await screen.findByText(/review\.application\.already_by/);
    expect(document.body.textContent).toContain("Primera Admin");
    expect(screen.getByText(/Line one/).textContent).toBe("Line one\nLine two");
    expect(screen.queryByRole("button", { name: "review.application.approve" })).toBeNull();
  });

  it("shows only the pressed button as working", async () => {
    let release: (v: null) => void = () => {};
    const router = createMemoryRouter(
      [{ path: "/", element: <ApplicationView application={view()} />, action: () => new Promise((r) => { release = r as never; }) }],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={router} />);
    fireEvent.click(screen.getByRole("button", { name: "review.application.decline" }));
    await waitFor(() => expect(router.state.navigation.state).toBe("submitting"));

    const spins = (name: string) => !!screen.getByRole("button", { name }).querySelector(".animate-spin");
    expect(spins("review.application.decline")).toBe(true);
    expect(spins("review.application.approve")).toBe(false);
    release(null);
  });
});

describe("where focus goes after an answer", () => {
  async function opened(adminLogin = "boss") {
    const admin = await seedAdmin(adminLogin);
    const id = await seedApplication(await seedUser());
    const address = `/admin/review/application/${id}`;
    const router = pageRouter(admin, address);
    render(<RouterProvider router={router} />);
    await screen.findByRole("button", { name: "review.application.approve" });
    return { admin, id, address, router };
  }

  /** Types the note and presses the button, as a person does: the page must see the submission begin. */
  function press(intent: "approve" | "decline", note: string) {
    fireEvent.change(screen.getByRole("textbox"), { target: { value: note } });
    fireEvent.click(screen.getByRole("button", { name: `review.application.${intent}` }));
  }

  it("moves to the note field, which the error text describes, when a decline has no note", async () => {
    await opened();
    press("decline", "");

    const field = await screen.findByRole("textbox");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const described = document.getElementById(field.getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(described.textContent).toContain("review.application.note_required");
  });

  it("moves to the sentence that says who answered when the answer is taken", async () => {
    await opened();
    press("decline", "Not this term.");

    const sentence = await screen.findByRole("status");
    await waitFor(() => expect(document.activeElement).toBe(sentence));
    expect(sentence.getAttribute("tabindex")).toBe("-1");
    expect(sentence.textContent).toContain("review.application.answered_by");
  });

  it("moves no focus when an application answered earlier is opened", async () => {
    const admin = await seedAdmin("boss");
    const id = await seedApplication(await seedUser());
    await answer(admin, id, { intent: "decline", note: "No." });
    render(<RouterProvider router={pageRouter(admin, `/admin/review/application/${id}`)} />);

    await screen.findByRole("status");
    expect(document.activeElement).toBe(document.body);
  });

  it("moves to the message when another administrator answered first", async () => {
    const first = await seedAdmin("first", "Primera Admin");
    const second = await seedAdmin("second");
    const id = await seedApplication(await seedUser());
    const address = `/admin/review/application/${id}`;
    render(<RouterProvider router={pageRouter(second, address)} />);
    await screen.findByRole("button", { name: "review.application.approve" });

    await answer(first, id, { intent: "decline", note: "No." });
    press("approve", "Yes");

    const message = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(message));
  });

  it("moves to the message when the application is gone", async () => {
    const { id } = await opened();
    await db.update(users).set({ deleted_at: "2026-12-10T00:00:00.000Z" }).where(eq(users.id, (await db.select().from(instructor_applications).where(eq(instructor_applications.id, id)))[0].user_id));
    press("decline", "Not this term.");

    const message = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(message));
  });
});

describe("the note", () => {
  const emoji = (n: number) => "😀".repeat(n);

  it("counts code points, with a line break as one character, and stores it that way", async () => {
    expect(noteChars(emoji(3))).toBe(3);
    expect(noteChars("a\r\nb\rc\nd")).toBe(7);
    expect(normalizeNote("a\r\nb\rc")).toBe("a\nb\nc");

    const admin = await seedAdmin("boss");
    const id = await seedApplication(await seedUser());
    // 2,000 emoji are 4,000 UTF-16 units, and 1,000 CRLF pairs are 2,000 units: both are within the limit.
    const note = `${emoji(1000)}${"\r\n".repeat(500)}${emoji(500)}`;
    expect(noteChars(note)).toBe(2000);
    expect(await answer(admin, id, { intent: "decline", note })).toEqual({ redirected: `/admin/review/application/${id}` });
    expect((await db.select().from(instructor_applications))[0].note).toBe(normalizeNote(note));
  });

  it("over the limit changes nothing and returns what was typed", async () => {
    const admin = await seedAdmin("boss");
    const user = await seedUser();
    const id = await seedApplication(user);
    const long = `${emoji(2001)} `;

    expect(await answer(admin, id, { intent: "decline", note: long })).toEqual({ error: "note_too_long", note: long });
    expect((await db.select().from(instructor_applications))[0].status).toBe("waiting");
  });

  it("is not checked before the application's state: one already answered says so first", async () => {
    const first = await seedAdmin("first");
    const second = await seedAdmin("second");
    const id = await seedApplication(await seedUser());
    await answer(first, id, { intent: "decline", note: "No." });

    expect(await answer(second, id, { intent: "decline", note: emoji(2001) })).toMatchObject({ error: "already" });
  });

  it("is counted on the page as it is typed, and the field has no length limit of its own", () => {
    const router = createMemoryRouter([{ path: "/", element: <ApplicationView application={view()} />, action: () => null }], { initialEntries: ["/"] });
    const { container } = render(<RouterProvider router={router} />);
    const field = container.querySelector("textarea")!;
    expect(field.hasAttribute("maxlength")).toBe(false);
    fireEvent.change(field, { target: { value: `${emoji(2001)}` } });
    expect(document.body.textContent).toContain("review.application.note_too_long");
    expect(document.body.textContent).toContain('"count":2001');
  });

  function noteAlerts() {
    return [...document.querySelectorAll("[role=alert], p")].filter((e) => e.className.includes("break-words"));
  }

  it("lets long words in the note and in the alerts break", () => {
    const decision = { status: "declined" as const, by: { name: "x", deleted: false }, at: "d", note: "n".repeat(300) };
    renderView(view({ status: "declined", decision }), { error: "already", decision, note: "kept" });
    expect(screen.getByRole("alert").className).toContain("break-words");
    expect(noteAlerts().length).toBeGreaterThan(1);
    expect(screen.getByText("n".repeat(300)).getAttribute("dir")).toBe("auto");
  });
});

describe("the account card", () => {
  it("gives the figures the People page gives for the same account", async () => {
    const admin = await seedAdmin("boss");
    const user = await seedUser({ github_login: "ana", created_at: "2026-02-03T00:00:00.000Z" });
    const run = (sqlText: string, ...p: unknown[]) => memory.prepare(sqlText).bind(...p).runNow();
    for (const [pid, role] of [[1, "convenor"], [2, "collaborator"], [3, "instructor"]] as const) {
      run("INSERT INTO projects (id, user_id, github_repo_full_name, installation_id) VALUES (?, ?, ?, 1)", pid, user, `o/r${pid}`);
      run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)", pid, user, role);
    }
    run("INSERT INTO member_editing_time (project_id, user_id, last_change_at) VALUES (1, ?, '2026-12-03T08:00:00.000Z')", user);
    run("INSERT INTO stat_days (day, person_ref, site_ref, items_edited) VALUES ('2026-12-04', ?, 's1', 1)", `u${user}`);
    const id = await seedApplication(user);

    const data = (await call(pageLoader, { request: get(), context: ctx(admin), params: page("application", id) })) as { request: ApplicationViewData };
    const people = await listPeople(db, { q: "ana", filter: "everyone" });
    const person = await readPerson(db, user);

    expect(people.rows[0].sites).toBe(3);
    expect(person!.sites).toHaveLength(3);
    expect(data.request.account.sites).toBe(people.rows[0].sites);
    expect(people.rows[0].lastEdited).toBe("2026-12-04");
    expect(person!.lastEdited).toBe("2026-12-04");
    expect(data.request.account.lastEdited).toBe("Dec 4, 2026");
    expect(data.request.account.joined).toBe("Feb 3, 2026");
  });
});

describe("after an answer", () => {
  const answered = (status: "approved" | "declined" | "withdrawn", over: Partial<ApplicationViewData> = {}) =>
    view({
      status,
      decision: { status, by: status === "withdrawn" ? null : { name: "Boss", deleted: false }, at: "1 day ago", note: null },
      ...over,
    });

  it.each(["approved", "declined"] as const)("says beside Write an email that the applicant has not been told by email, when it was %s", (status) => {
    renderView(answered(status));
    const told = screen.getByText('review.application.not_told {"name":"Ana"}');
    const link = screen.getByRole("link", { name: "review.application.write_email" });
    expect(link.getAttribute("href")).toBe("mailto:ana%40example.org?subject=x");
    expect(told.parentElement).toBe(link.parentElement);
  });

  it("says it also where the address cannot be written to, when there is no link", () => {
    renderView(answered("approved", { mail: null }));
    expect(screen.getByText('review.application.not_told {"name":"Ana"}')).toBeTruthy();
    expect(screen.queryByRole("link", { name: "review.application.write_email" })).toBeNull();
  });

  it("still gives the link to write an email once the application is approved or declined", async () => {
    const admin = await seedAdmin("boss");
    for (const intent of ["approve", "decline"]) {
      const id = await seedApplication(await seedUser({ github_login: `a-${intent}` }), { email: "ana@example.org" });
      await answer(admin, id, { intent, note: "Note." });
      const data = (await call(pageLoader, { request: get(), context: ctx(admin), params: page("application", id) })) as { request: ApplicationViewData };
      expect(data.request.status).toBe(intent === "approve" ? "approved" : "declined");
      expect(data.request.mail).toMatch(/^mailto:ana%40example\.org\?subject=/);
    }
  });

  it("does not say it of an application the applicant withdrew", () => {
    renderView(answered("withdrawn"));
    expect(screen.queryByText(/review\.application\.not_told/)).toBeNull();
  });

  it("does not say it while the application waits for an answer", () => {
    renderView(view());
    expect(screen.queryByText(/review\.application\.not_told/)).toBeNull();
  });
});

describe("the mail link", () => {
  it("is addressed to the reply email, with a subject in the language the applicant applied in", async () => {
    const admin = await seedAdmin("boss");
    const es = await seedApplication(await seedUser({ github_login: "es" }), { language: "es" });
    const en = await seedApplication(await seedUser({ github_login: "en" }), { language: "en", email: "b@example.org" });
    const mail = async (id: number) =>
      ((await call(pageLoader, { request: get(), context: ctx(admin), params: page("application", id) })) as { request: ApplicationViewData }).request.mail;

    const [spanish, english] = [new URL((await mail(es))!), new URL((await mail(en))!)];
    expect(decodeURIComponent(spanish.pathname)).toBe("ana@example.org");
    expect(decodeURIComponent(english.pathname)).toBe("b@example.org");
    expect([...spanish.searchParams.keys()]).toEqual(["subject"]);
  });

  it("is not made for an address that could be two recipients, and the page then shows no link", async () => {
    const admin = await seedAdmin("boss");
    const id = await seedApplication(await seedUser(), { email: "a@b.org,c@d.org" });
    const data = (await call(pageLoader, { request: get(), context: ctx(admin), params: page("application", id) })) as { request: ApplicationViewData };
    expect(data.request.mail).toBeNull();

    renderView(data.request);
    expect(screen.queryByRole("link", { name: "review.application.write_email" })).toBeNull();
    expect(screen.getByText("a@b.org,c@d.org")).toBeTruthy();
  });

  it("mailLink('a@b.org?bcc=x@y.org', 'Hi & bye') adds no field", () => {
    const href = mailLink("a@b.org?bcc=x@y.org", "Hi & bye")!;
    expect(href).toBe("mailto:a%40b.org%3Fbcc%3Dx%40y.org?subject=Hi%20%26%20bye");
    const url = new URL(href);
    expect([...url.searchParams.keys()]).toEqual(["subject"]);
    expect(url.searchParams.get("subject")).toBe("Hi & bye");
  });

  it("keeps every hostile subject one value, and reads back the address it was given", () => {
    const subjects = ["a&cc=x@y.org", "a\r\nBcc: x@y.org", "a#b", "100% sure", "é ñ 😀", "x?subject=y", "a=b&c=d"];
    for (const subject of subjects) {
      const url = new URL(mailLink("ana+tag@example.org", subject)!);
      expect([...url.searchParams.keys()]).toEqual(["subject"]);
      expect(url.searchParams.get("subject")).toBe(subject);
      expect(url.hash).toBe("");
      expect(decodeURIComponent(url.pathname)).toBe("ana+tag@example.org");
    }
  });

  it("gives no link for an address with a comma, a semicolon, a space, a bracket, a quote or a line break", () => {
    for (const address of ["a@b.org,c@d.org", "a@b.org;c@d.org", "a@b.org c@d.org", "<a@b.org>", "Ana <a@b.org>", '"a"@b.org', "a@b.org\nbcc:x@y.org", ""]) {
      expect(mailLink(address, "s"), JSON.stringify(address)).toBeNull();
    }
  });
});
