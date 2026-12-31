// @vitest-environment jsdom

/**
 * Suspending and restoring an account as an administrator does it, and what a
 * suspended person reads on the sign-in page: the real loaders and actions on
 * the database in memory, and the pages rendered with the English strings.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";

vi.mock("~/i18n/i18next.server", () => ({ getLocale: vi.fn(async () => "en") }));

import en from "~/i18n/locales/en/admin.json";
import enAuth from "~/i18n/locales/en/auth.json";
import esAuth from "~/i18n/locales/es/auth.json";
import enTeam from "~/i18n/locales/en/team.json";
import { adminContext } from "~/middleware/admin.server";
import * as administratorsPage from "~/routes/_admin.administrators";
import * as peoplePage from "~/routes/_admin.people";
import * as personPage from "~/routes/_admin.people.$userId";
import SignIn from "~/routes/_auth.signin";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";

let memory: MemoryD1;
let closed: string[];
let later: Promise<unknown>[];
const i18n = i18next.createInstance();
const run = (sql: string) => memory.raw.exec(sql);
const value = (sql: string) => Object.values(memory.raw.prepare(sql).get() as Record<string, unknown>)[0];

function addUser(id: number, more = "") {
  run(`INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at, created_at)
    VALUES (${id}, ${id}, 'user${id}', 'a', 'r', '2999', '2999', '2026-05-01T00:00:00.000Z')`);
  if (more) run(`UPDATE users SET ${more} WHERE id = ${id}`);
}
const SUSPENDED = "suspended_at = '2026-12-20T00:00:00.000Z', suspended_by = 3, suspension_reason = 'Reported as stolen'";

const contextValue = () => ({
  get: (key: unknown) => (key === adminContext ? { id: 1, admin_since: "2026-01-01", admin_added_by: null, deleted_at: null, suspended_at: null } : null),
  cloudflare: {
    env: {
      DB: asD1(memory),
      SESSION_SECRET: "s",
      COLLABORATION: {
        idFromName: (name: string) => name,
        get: (name: string) => ({ fetch: async (r: Request) => { closed.push(`${name}${new URL(r.url).search}`); return new Response("OK"); } }),
      },
    },
    ctx: { waitUntil: (work: Promise<unknown>) => { later.push(work); } },
  },
});
const withContext = (fn: unknown) => (args: object) => (fn as (a: object) => unknown)({ ...args, context: contextValue() });

function open(address: string) {
  const stub = (path: string, mod: { default: unknown; loader: unknown; action?: unknown }) => ({
    path, Component: mod.default, loader: withContext(mod.loader), ...(mod.action ? { action: withContext(mod.action) } : {}), HydrateFallback: () => null,
    ErrorBoundary: () => <p>error page</p>,
  });
  const Stub = createRoutesStub([
    stub("/admin/people", peoplePage), stub("/admin/people/:userId", personPage), stub("/admin/administrators", administratorsPage),
    { path: "/signin", Component: SignIn },
  ] as never);
  return render(<I18nextProvider i18n={i18n}><Stub initialEntries={[address]} /></I18nextProvider>);
}
const rowsOf = async (name: string) =>
  within(await screen.findByRole("region", { name })).getAllByRole("row").slice(1).map((r) => r.textContent);
const status = async (text: string) => waitFor(() => expect(screen.getByRole("status").textContent).toBe(text));

/** Opens the question, types `reason`, and sends it. */
async function suspend(reason: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Suspend account" }));
  const dialog = screen.getByRole("dialog", { name: "Suspend this account?" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Suspend account" }));
}

beforeEach(async () => {
  await i18n.use(initReactI18next).init({
    lng: "en", ns: ["admin", "team", "auth"], defaultNS: "admin",
    resources: { en: { admin: en, team: enTeam, auth: enAuth } }, interpolation: { escapeValue: false },
  });
  memory = createMemoryD1();
  closed = [];
  later = [];
  addUser(1, "admin_since = '2026-01-01', github_name = 'Super'");
  addUser(2, "github_name = 'Ana'");
  addUser(3, "admin_since = '2026-02-01', admin_added_by = 1, github_name = 'Berta'");
  run(`INSERT INTO projects (id, user_id, github_repo_full_name, installation_id) VALUES (7, 1, 'o/r', 1);
    INSERT INTO project_members (project_id, user_id, role) VALUES (7, 2, 'collaborator')`);
});
afterEach(() => { cleanup(); memory.close(); });

describe("suspending an account on a person's page", () => {
  it("asks with what will happen and what will not, and changes nothing on Cancel", async () => {
    open("/admin/people/2");
    fireEvent.click(await screen.findByRole("button", { name: "Suspend account" }));
    const dialog = screen.getByRole("dialog", { name: "Suspend this account?" });
    expect(dialog.textContent).toContain("signed out");
    expect(dialog.textContent).toContain("stay as they are");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(value("SELECT suspended_at FROM users WHERE id = 2")).toBeNull();
  });

  it("suspends, says so, shows who, when, and why, closes the open connections, and hides Make administrator", async () => {
    open("/admin/people/2");
    expect(await screen.findByRole("button", { name: "Make administrator" })).toBeTruthy();
    await suspend("  Reported as stolen ");
    await status("The account of Ana is suspended.");
    expect(value("SELECT suspension_reason FROM users WHERE id = 2")).toBe("Reported as stolen");
    const restore = await screen.findByRole("button", { name: "Restore account" });
    const card = restore.closest("section")!;
    expect(card.textContent).toContain("Super");
    expect(card.textContent).toContain("Reported as stolen");
    expect(card.textContent).toContain(String(new Date().getUTCFullYear()));
    expect(screen.queryByRole("button", { name: "Suspend account" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Make administrator" })).toBeNull();
    expect(screen.getByRole("button", { name: "Give access" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await rowsOf("Changes made by administrators"))[0]).toMatch(/^Account suspendedSuper/);
    await Promise.all(later);
    expect(closed).toEqual(["7?userId=2"]);
  });

  it("refuses an empty reason and one that is too long, keeps what was typed, and moves to the field", async () => {
    open("/admin/people/2");
    await suspend("   ");
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("Write a reason"));
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    const long = "y".repeat(501);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: long } });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend account" }));
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("longer than 500 characters"));
    await waitFor(() => expect(value("SELECT count(*) FROM admin_actions")).toBe(0));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(long);
    expect(value("SELECT suspended_at FROM users WHERE id = 2")).toBeNull();
    expect(closed).toEqual([]);
  });

  it("the server gives a refused reason back as it was typed", async () => {
    const send = (reason: string) => personPage.action({
      request: new Request("https://c.test/", { method: "POST", body: new URLSearchParams({ intent: "suspend_account", reason }) }),
      context: contextValue(), params: { userId: "2" },
    } as never);
    expect(await send(" \r\n")).toMatchObject({ result: "reason_required", reason: " \n" });
    expect(await send("y".repeat(501))).toMatchObject({ result: "reason_too_long", reason: "y".repeat(501) });
    expect(later).toEqual([]);
  });

  it("restores without a question, and offers the role again", async () => {
    run(`UPDATE users SET ${SUSPENDED} WHERE id = 2`);
    open("/admin/people/2");
    const restore = await screen.findByRole("button", { name: "Restore account" });
    expect(restore.closest("section")!.textContent).toMatch(/Berta.*Dec 20, 2026.*Reported as stolen/);
    fireEvent.click(restore);
    await status("Ana can sign in again.");
    expect(value("SELECT suspended_at FROM users WHERE id = 2")).toBeNull();
    expect(await screen.findByRole("button", { name: "Suspend account" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Make administrator" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await rowsOf("Changes made by administrators"))[0]).toMatch(/^Account restoredSuper/);
  });

  it("says who acted first when another administrator did", async () => {
    open("/admin/people/2");
    await screen.findByRole("button", { name: "Suspend account" });
    run(`UPDATE users SET ${SUSPENDED} WHERE id = 2;
      INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, created_at) VALUES (3, 'account_suspended', 'user', '2', '2026-12-20T00:00:00.000Z')`);
    await suspend("Mine");
    await status("Berta already suspended this account on Dec 20, 2026. Nothing was changed.");
    expect(value("SELECT suspension_reason FROM users WHERE id = 2")).toBe("Reported as stolen");
    run(`UPDATE users SET suspended_at = NULL WHERE id = 2;
      INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, created_at) VALUES (3, 'account_restored', 'user', '2', '2026-12-21T00:00:00.000Z')`);
    fireEvent.click(await screen.findByRole("button", { name: "Restore account" }));
    await status("Berta already restored this account on Dec 21, 2026. Nothing was changed.");
  });

  it("offers no button for an administrator, and says so when the person became one meanwhile", async () => {
    open("/admin/people/3");
    expect(await screen.findByText(/^An administrator's account cannot be suspended\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Suspend account" })).toBeNull();
    cleanup();
    open("/admin/people/2");
    await screen.findByRole("button", { name: "Suspend account" });
    run("UPDATE users SET admin_since = '2026-12-01', admin_added_by = 1 WHERE id = 2");
    await suspend("Too late");
    await status("Ana is an administrator. Remove that role first. Nothing was changed.");
    expect(value("SELECT suspended_at FROM users WHERE id = 2")).toBeNull();
  });

  it("does not make an administrator of someone suspended meanwhile", async () => {
    open("/admin/people/2");
    fireEvent.click(await screen.findByRole("button", { name: "Make administrator" }));
    run(`UPDATE users SET ${SUSPENDED} WHERE id = 2`);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Make administrator" }));
    await status("The account of Ana is suspended. Restore it first. Nothing was changed.");
    expect(value("SELECT admin_since FROM users WHERE id = 2")).toBeNull();
  });

  it("answers 404 when the acting administrator's role was removed before the change", async () => {
    run(`UPDATE users SET ${SUSPENDED} WHERE id = 2; UPDATE users SET admin_since = NULL WHERE id = 1`);
    for (const intent of ["suspend_account", "restore_account"]) {
      const request = new Request("https://c.test/", { method: "POST", body: new URLSearchParams({ intent, reason: "r" }) });
      await expect(personPage.action({ request, context: contextValue(), params: { userId: "2" } } as never)).rejects.toMatchObject({ status: 404 });
    }
    expect(value("SELECT suspended_by FROM users WHERE id = 2")).toBe(3);
  });
});

describe("the other pages of the area", () => {
  it("the list of people marks a suspended account, and a filter keeps only those", async () => {
    run(`UPDATE users SET ${SUSPENDED} WHERE id = 2`);
    open("/admin/people");
    const marked = (await rowsOf("People")).filter((r) => r!.includes("Suspended"));
    expect(marked).toEqual([expect.stringMatching(/^Anauser2/)]);
    fireEvent.click(screen.getByRole("link", { name: "Suspended" }));
    await waitFor(async () => expect(await rowsOf("People")).toHaveLength(1));
    expect(screen.getByText("1 account found")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Reported as stolen");
  });

  it("the record names both changes, without the reason", async () => {
    run(`UPDATE users SET ${SUSPENDED} WHERE id = 2;
      INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, created_at)
        VALUES (3, 'account_suspended', 'user', '2', '2026-12-20T00:00:00.000Z'), (3, 'account_restored', 'user', '2', '2026-12-21T00:00:00.000Z')`);
    open("/admin/administrators");
    expect(await screen.findByText("Suspended an account")).toBeTruthy();
    expect(screen.getByText("Restored an account")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Reported as stolen");
  });

  it("adding a suspended person as an administrator is refused with its reason", async () => {
    run(`UPDATE users SET ${SUSPENDED} WHERE id = 2`);
    open("/admin/administrators");
    fireEvent.click(await screen.findByRole("button", { name: "Add an administrator" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "user2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await status("The account of Ana (@user2) is suspended, so nobody was added.");
    expect(value("SELECT admin_since FROM users WHERE id = 2")).toBeNull();
  });
});

describe("the sign-in page", () => {
  it("tells a suspended person so and where to write, and keeps the button", async () => {
    open("/signin?reason=suspended");
    expect((await screen.findByText(/Your account is suspended\./)).textContent).toBe("Your account is suspended. To ask about it, write to us.");
    expect(screen.getByRole("link", { name: "write to us" }).getAttribute("href")).toBe("mailto:hello@telar.org");
    expect(screen.getByRole("button", { name: "Sign in with GitHub" })).toBeTruthy();
  });

  it("gives the Spanish address in Spanish", async () => {
    i18n.addResourceBundle("es", "auth", esAuth);
    await i18n.changeLanguage("es");
    try {
      open("/signin?reason=suspended");
      expect((await screen.findByRole("link", { name: "escríbenos" })).getAttribute("href")).toBe("mailto:hola@telar.org");
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("says nothing of it otherwise", async () => {
    open("/signin");
    await screen.findByRole("button", { name: "Sign in with GitHub" });
    expect(screen.queryByText(/suspended/)).toBeNull();
  });
});
