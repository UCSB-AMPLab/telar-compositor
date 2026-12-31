/**
 * What the tests of the requests sent from telar.org share: the real schema in
 * memory, three accounts, a showcase service that keeps the rules of the real
 * one over the rows `teaching` and `showcase`, and the helpers that call the
 * request page's loader and action, render it, and read what it shows.
 *
 * @version v1.6.0-beta
 */

import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, RouterProvider, createMemoryRouter, useActionData, useLoaderData } from "react-router";
import { createInstance, type i18n } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import resources from "~/i18n/locales";
import { getDb } from "~/lib/db.server";
import { adminContext } from "~/middleware/admin.server";
import type { RequestEnv } from "~/lib/requests.server";
import { requestEnv, type ShowcaseRow, type ShowcaseService, type TeachingRow } from "~/lib/showcase.server";
import AdminReview, { loader as listLoader } from "~/routes/_admin.review";
import AdminRequest, * as pageRoute from "~/routes/_admin.review.$source.$id";
import { asD1, createMemoryD1, type MemoryD1 } from "./d1-memory";

export const ADMIN = 1;
export const SECOND = 2;
export const ANA = 3;

export let memory: MemoryD1;
export let db: ReturnType<typeof getDb>;
export let i18next: i18n;
/** The service's rows; a test replaces them with `setTeaching` and `setShowcase`, so every importer sees the same arrays. */
export const teaching: TeachingRow[] = [];
export const showcase: ShowcaseRow[] = [];
/** Every call the service got, by method and arguments. */
export const calls: unknown[][] = [];
export const setTeaching = (rows: TeachingRow[]) => void teaching.splice(0, teaching.length, ...rows);
export const setShowcase = (rows: ShowcaseRow[]) => void showcase.splice(0, showcase.length, ...rows);
export const resetCalls = () => void calls.splice(0, calls.length);

export function addUser(id: number, login: string, name: string | null, admin = false) {
  memory.prepare(
    `INSERT INTO users (id, github_id, github_login, github_name, encrypted_access_token, encrypted_refresh_token,
      access_token_expires_at, refresh_token_expires_at, course_access, admin_since, created_at)
     VALUES (?, ?, ?, ?, 'a', 'r', '2999-01-01', '2999-01-01', 0, ?, '2026-04-02T00:00:00.000Z')`,
  ).bind(id, 1000 + id, login, name, admin ? "2026-01-01T00:00:00Z" : null).runNow();
}

export const request = (over: Partial<TeachingRow> = {}): TeachingRow => ({
  id: "req1", created_at: "2026-12-05T10:00:00Z", name: "Ana Pérez", email: "ana@example.org", github: "ANA-perez",
  institution: "Universidad Ejemplo", course: "Maps of the coast\nTwo groups", language: "en", status: "pending", ...over,
});
export const project = (over: Partial<ShowcaseRow> = {}): ShowcaseRow => ({
  id: "proj1", created_at: "2026-12-04T10:00:00.000Z", name: "Luz Marina", email: "luz@example.org", title: "A map of voices",
  url: "https://example.org/voices", description: "What we made", language: "es", language_other: null, context: "class",
  context_detail: "History 101", authorship: "group", method: "compositor", feedback: "Good", consent: "named", status: "pending",
  reviewed_at: null, telar_version: "1.8.2", image_url: "https://example.org/a.jpg", image_locked: 0, ...over,
});

let decisions = 0;
/** The date of a decision, each later than the one before. */
export const nextDate = () => new Date(Date.UTC(2026, 11, 10, 0, 0, ++decisions)).toISOString().replace(".000Z", "Z");
/** The date of the last decision, as a page opened now carries it. */
export const shown = () => showcase[0].reviewed_at ?? "";

/** A service with the real one's rules over the rows above. `over` replaces methods. */
export function service(over: Partial<ShowcaseService> = {}): ShowcaseService {
  const own: ShowcaseService = {
    list: async (tab) => ({
      showcase: tab === "contacted" ? [] : showcase.filter((r) => (r.status === "pending") === (tab === "waiting")),
      teaching: teaching.filter((r) => r.status === { waiting: "pending", contacted: "contacted", answered: "closed" }[tab]),
    }),
    showcase: async (id) => showcase.find((r) => r.id === id) ?? null,
    teaching: async (id) => teaching.find((r) => r.id === id) ?? null,
    approve: async (id, from, seen) => {
      const r = showcase.find((x) => x.id === id);
      if (!r) return { ok: false, reason: "not_found" };
      if (r.status !== from || r.reviewed_at !== seen) return { ok: false, reason: "already", status: r.status };
      if (r.consent !== "named" && r.consent !== "anonymous") return { ok: false, reason: "no_permission" };
      Object.assign(r, { status: "approved", reviewed_at: nextDate() });
      return { ok: true };
    },
    decline: async (id, from, seen) => {
      const r = showcase.find((x) => x.id === id);
      if (!r) return { ok: false, reason: "not_found" };
      if (r.status !== from || r.reviewed_at !== seen) return { ok: false, reason: "already", status: r.status };
      Object.assign(r, { status: "rejected", reviewed_at: nextDate() });
      return { ok: true };
    },
    setConsent: async (id, consent, from) => {
      const r = showcase.find((x) => x.id === id);
      if (!r) return { ok: false, reason: "not_found" };
      if (r.status === "approved") return { ok: false, reason: "already", status: r.status };
      if (r.consent !== from) return { ok: false, reason: "already", status: r.consent };
      r.consent = consent;
      return { ok: true };
    },
    setPicture: async (id, url) => {
      if (!url.startsWith("https://")) return { ok: false, reason: "bad_address" };
      const r = showcase.find((x) => x.id === id)!;
      r.image_url = url;
      r.image_locked = 1;
      return { ok: true };
    },
    useAutomaticPicture: async () => ({ ok: true }),
    setTeachingStatus: async (id, status, from) => {
      const r = teaching.find((x) => x.id === id);
      if (!r) return { ok: false, reason: "not_found" };
      if (r.status !== from) return { ok: false, reason: "already", status: r.status };
      r.status = status;
      return { ok: true };
    },
    titles: async (ids) => Object.fromEntries(showcase.filter((r) => ids.includes(r.id)).map((r) => [r.id, r.title])),
    ...over,
  };
  return Object.fromEntries(
    Object.entries(own).map(([name, fn]) => [name, (...args: unknown[]) => {
      calls.push([name, ...args]);
      return (fn as (...a: unknown[]) => unknown)(...args);
    }]),
  ) as unknown as ShowcaseService;
}

export const silent = () => new Promise<never>(() => {});
export const never = () => service({ list: silent, showcase: silent, teaching: silent });
export const envWith = (SHOWCASE?: ShowcaseService): RequestEnv => ({ DB: asD1(memory), ...(SHOWCASE ? { SHOWCASE } : {}) });
/** The bindings as one request has them. */
export const oneRequest = (SHOWCASE?: ShowcaseService) => requestEnv({ env: envWith(SHOWCASE) });

export function ctx(SHOWCASE?: ShowcaseService, adminId: number | null = ADMIN) {
  const row = adminId ? { id: adminId, admin_since: "2026-01-01T00:00:00Z", admin_added_by: null, deleted_at: null } : null;
  return { get: (key: unknown) => (key === adminContext ? row : null), cloudflare: { env: envWith(SHOWCASE) } };
}
export const run = (fn: unknown, args: Record<string, unknown>) => (fn as (a: unknown) => Promise<never>)(args);
export const get = (address: string) => new Request(`https://compositor.test${address}`);

/** What the action answers. */
export function press(source: "telar" | "showcase", id: string, fields: Record<string, string>, s: ShowcaseService, adminId: number | null = ADMIN) {
  const req = new Request(`https://compositor.test/admin/review/${source}/${id}`, { method: "POST", body: new URLSearchParams(fields) });
  return run(pageRoute.action, { request: req, context: ctx(s, adminId), params: { source, id } }) as Promise<Record<string, unknown>>;
}

export const wrap = (node: ReactNode) => render(<I18nextProvider i18n={i18next}>{node}</I18nextProvider>);

/** The request's page with the route's loader, action and revalidation, each request with a context of its own. */
export async function open(source: "telar" | "showcase", id: string, s: ShowcaseService, search = "", adminId = ADMIN) {
  const Component = () => (
    <AdminRequest {...({ loaderData: useLoaderData(), actionData: useActionData() } as unknown as ComponentProps<typeof AdminRequest>)} />
  );
  const router = createMemoryRouter(
    [{
      path: "/admin/review/:source/:id",
      loader: (a: object) => run(pageRoute.loader, { ...a, context: ctx(s, adminId) }),
      action: (a: object) => run(pageRoute.action, { ...a, context: ctx(s, adminId) }),
      shouldRevalidate: pageRoute.shouldRevalidate as never,
      Component,
      ErrorBoundary: () => <p>the error page</p>,
    }],
    { initialEntries: [`/admin/review/${source}/${id}${search}`] },
  );
  const view = wrap(<RouterProvider router={router} />);
  await screen.findByRole("heading", { level: 1 });
  return { router, ...view };
}
/** Looks an account up in the page's field. */
export function find(username: string) {
  fireEvent.change(screen.getByLabelText("GitHub username"), { target: { value: username } });
  fireEvent.click(button("Find account"));
}
export const APPROVE = "Approve this account";
/** What approving an account answers: the address it leads to, or its data. */
export const approve = (userId: number, username: string, s: ShowcaseService, adminId = ADMIN, from = "pending") =>
  press("telar", "req1", { intent: "approve", from, userId: String(userId), username }, s, adminId).catch((e: unknown) => {
    if (e instanceof Response && e.status === 302) return e.headers.get("Location");
    throw e;
  });
export const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
export const line = () => screen.getByRole("status").textContent;

export const access = (id: number) => (memory.raw.prepare("SELECT course_access AS a FROM users WHERE id = ?").get(id) as { a: number }).a;
export const entries = () =>
  memory.raw.prepare("SELECT administrator_id, action, subject_type, subject_ref, outcome, request_ref FROM admin_actions ORDER BY id").all() as Array<Record<string, unknown>>;
export const outcomes = () => entries().map((e) => `${e.action} ${e.outcome}`);


export const seedApplication = (id: number, createdAt: string) => {
  addUser(100 + id, `applicant${id}`, null);
  memory.prepare(
    `INSERT INTO instructor_applications (id, user_id, name, email, plan, language, status, created_at)
     VALUES (?, ?, 'A', 'a@example.org', 'A course', 'en', 'waiting', ?)`,
  ).bind(id, 100 + id, createdAt).runNow();
};

export async function showList(s?: ShowcaseService, address = "/admin/review") {
  const c = ctx(s);
  const data = await run(listLoader, { request: get(address), context: c, params: {} });
  wrap(<MemoryRouter><AdminReview {...({ loaderData: data } as unknown as ComponentProps<typeof AdminReview>)} /></MemoryRouter>);
  return data as { waiting: number; telarOrg: string; rows: Array<{ source: string; from: string; status: string }> };
}

/** Registers the hooks every file of these tests needs: the real schema in memory, three accounts, one request and one project. */
export function installRig() {
  beforeAll(async () => {
    i18next = createInstance();
    await i18next.use(initReactI18next).init({ resources, lng: "en", defaultNS: "common", interpolation: { escapeValue: false } });
  });
  beforeEach(() => {
    memory = createMemoryD1();
    db = getDb(asD1(memory));
    addUser(ADMIN, "boss", "Beatriz Admin", true);
    addUser(SECOND, "second", "Segundo Admin", true);
    addUser(ANA, "ana-PEREZ", "Ana Pérez");
    setTeaching([request()]);
    setShowcase([project()]);
    resetCalls();
    decisions = 0;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    memory.close();
  });
}
