// @vitest-environment jsdom

/**
 * The people, person, sites, and overview pages as an administrator uses them:
 * the real loaders and actions on the database in memory, and the page
 * rendered from what they answer, with the English strings.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";

let locale = "en";
vi.mock("~/i18n/i18next.server", () => ({ getLocale: vi.fn(async () => locale) }));

import en from "~/i18n/locales/en/admin.json";
import enTeam from "~/i18n/locales/en/team.json";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { adminContext } from "~/middleware/admin.server";
import * as overview from "~/routes/_admin._index";
import * as peoplePage from "~/routes/_admin.people";
import * as personPage from "~/routes/_admin.people.$userId";
import * as sitesPage from "~/routes/_admin.sites";
import { dateLabel, dayLabel } from "~/lib/admin-dates";

let memory: MemoryD1;
let adminId = 1;
const i18n = i18next.createInstance();
const run = (sql: string) => memory.raw.exec(sql);
const value = (sql: string) => Object.values(memory.raw.prepare(sql).get() as Record<string, unknown>)[0];

function addUser(id: number, more = "") {
  run(`INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at, created_at)
    VALUES (${id}, ${id}, 'user${id}', 'a', 'r', '2999', '2999', '2026-05-01T00:00:00.000Z')`);
  if (more) run(`UPDATE users SET ${more} WHERE id = ${id}`);
}
function addSite(id: number, more = "") {
  run(`INSERT INTO projects (id, user_id, github_repo_full_name, installation_id) VALUES (${id}, 1, 'o/r${id}', 1);
    INSERT INTO project_config (project_id, title) VALUES (${id}, 'Site ${id}')`);
  if (more) run(`UPDATE projects SET ${more} WHERE id = ${id}`);
}

const contextValue = () => ({
  get: (key: unknown) => (key === adminContext ? { id: adminId, admin_since: "2026-01-01", admin_added_by: null, deleted_at: null } : null),
  cloudflare: { env: { DB: asD1(memory) } },
});
const withContext = (fn: unknown) => (args: object) => (fn as (a: object) => unknown)({ ...args, context: contextValue() });

function open(address: string) {
  const stub = (path: string, mod: { default: unknown; loader: unknown; action?: unknown }) => ({
    path, Component: mod.default, loader: withContext(mod.loader), ...(mod.action ? { action: withContext(mod.action) } : {}), HydrateFallback: () => null,
    ErrorBoundary: () => <p>error page</p>,
  });
  const Stub = createRoutesStub([
    stub("/admin", overview), stub("/admin/people", peoplePage), stub("/admin/people/:userId", personPage), stub("/admin/sites", sitesPage),
    { path: "/start", Component: () => <p>start page</p> },
  ] as never);
  return render(<I18nextProvider i18n={i18n}><Stub initialEntries={[address]} /></I18nextProvider>);
}
const rowsOf = async (name: string) =>
  within(await screen.findByRole("region", { name })).getAllByRole("row").slice(1).map((r) => r.textContent);

beforeEach(async () => {
  locale = "en";
  adminId = 1;
  await i18n.use(initReactI18next).init({ lng: "en", ns: ["admin", "team"], defaultNS: "admin", resources: { en: { admin: en, team: enTeam } }, interpolation: { escapeValue: false } });
  memory = createMemoryD1();
  addUser(1, "admin_since = '2026-01-01', github_name = 'Super'");
});
afterEach(() => { cleanup(); memory.close(); });

describe("people", () => {
  it("lists people with their access, and says how many the search found", async () => {
    addUser(2, "course_access = 1, github_name = 'Ana'"); addUser(3);
    open("/admin/people?q=user");
    expect(await screen.findByText("3 accounts found")).toBeTruthy();
    expect(await rowsOf("People")).toEqual([
      "user3Author0May 1, 2026NeverOpen user3", "Anauser2Instructor0May 1, 2026NeverOpen Ana", "Superuser1Superadmin0May 1, 2026NeverOpen Super",
    ]);
  });

  it("carries the search into the filters and the next page, and starts a new filter from the first page", async () => {
    for (let id = 2; id <= 60; id += 1) addUser(id, "course_access = 1");
    open("/admin/people?q=user&filter=instructors");
    const next = await screen.findByRole("link", { name: "Next page" });
    expect(next.getAttribute("href")).toBe("/admin/people?q=user&filter=instructors&page=_11");
    expect(screen.queryByRole("link", { name: "First page" })).toBeNull();
    expect(screen.getByRole("link", { name: "Everyone" }).getAttribute("href")).toBe("/admin/people?q=user");
    expect(screen.getByRole("link", { name: "Instructors" }).getAttribute("aria-current")).toBe("true");
    fireEvent.click(next);
    expect((await screen.findByRole("link", { name: "First page" })).getAttribute("href")).toBe("/admin/people?q=user&filter=instructors");
    await waitFor(async () => expect(await rowsOf("People")).toHaveLength(9));
    expect(screen.queryByRole("link", { name: "Next page" })).toBeNull();
  });
});

describe("a page value the list did not give", () => {
  it("shows the first page, with no link to it", async () => {
    addSite(1);
    for (const path of ["people", "sites"]) {
      open(`/admin/${path}?page=nonsense`);
      expect(await rowsOf(path === "people" ? "People" : "Sites")).toHaveLength(1);
      expect(screen.queryByRole("link", { name: "First page" })).toBeNull();
      cleanup();
    }
  });
});

describe("sites", () => {
  it("links a published site only", async () => {
    addSite(1, "github_pages_url = 'https://a.example/one', last_published_at = '2026-10-01T00:00:00.000Z'");
    addSite(2, "github_pages_url = 'https://a.example/two'"); addSite(3, "last_published_at = '2026-10-01T00:00:00.000Z'");
    open("/admin/sites");
    const rows = await rowsOf("Sites");
    expect(rows[0]).toContain("Address not recorded");
    expect(rows[1]).toMatch(/Site00NeverNeverNot published$/);
    expect(document.body.textContent).not.toContain("a.example/two");
    const links = screen.getAllByRole("link", { name: /View site/ });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["https://a.example/one"]);
    expect(links[0].getAttribute("rel")).toBe("noreferrer");
  });
});

describe("the lists' downloads", () => {
  it("link to the file for the search and the filter on screen, and to the whole list without either", async () => {
    open("/admin/people");
    expect((await screen.findByRole("link", { name: "Download as CSV" })).getAttribute("href")).toBe("/admin/people.csv");
    cleanup();
    open("/admin/people?q=%C3%B1&filter=instructors");
    expect((await screen.findByRole("link", { name: "Download as CSV" })).getAttribute("href")).toBe("/admin/people.csv?q=%C3%B1&filter=instructors");
    cleanup();
    open("/admin/sites?q=a+b&filter=unpublished");
    expect((await screen.findByRole("link", { name: "Download as CSV" })).getAttribute("href")).toBe("/admin/sites.csv?q=a+b&filter=unpublished");
  });
});

describe("the sites on a person's page", () => {
  it("give the address and a View site link for a published site only, with the kind of each", async () => {
    addUser(2);
    addSite(1, "github_pages_url = 'https://a.example/one', last_published_at = '2026-10-01T00:00:00.000Z'");
    addSite(2, "github_pages_url = 'https://a.example/draft'");
    addSite(3, "kind = 'course'");
    for (const id of [1, 2, 3]) run(`INSERT INTO project_members (project_id, user_id, role) VALUES (${id}, 2, 'convenor')`);
    open("/admin/people/2");
    const rows = await rowsOf("Sites");
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r?.includes("Site 1"))).toContain("a.example/one");
    expect(rows.find((r) => r?.includes("Site 3"))).toContain("Course");
    expect(document.body.textContent).not.toContain("a.example/draft");
    const links = screen.getAllByRole("link", { name: /View site/ });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["https://a.example/one"]);
    expect(links[0].getAttribute("rel")).toBe("noreferrer");
    expect(rows.find((r) => r?.includes("Site 2"))).toContain("Not published");
  });
});

describe("the changes on a person's page", () => {
  it("link a decision to its application, and an access given for a request to that request", async () => {
    addUser(2);
    run(`INSERT INTO instructor_applications (id, user_id, name, email, plan, language, created_at) VALUES (7, 2, 'N', 'n@x', 'p', 'en', '2026-05-01');
      INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, created_at) VALUES (1, 'application_approved', 'application', '7', 'done', '2026-12-01');
      INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, request_ref, created_at) VALUES (1, 'access_given', 'user', '2', 'done', 'telar:r1', '2026-12-02');
      INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, created_at) VALUES (1, 'access_removed', 'user', '2', 'done', '2026-12-03')`);
    open("/admin/people/2");
    expect((await screen.findByRole("link", { name: "View application" })).getAttribute("href")).toBe("/admin/review/application/7");
    expect(screen.getByRole("link", { name: "Request from telar.org" }).getAttribute("href")).toBe("/admin/review/telar/r1");
    expect(screen.getAllByRole("link", { name: /View application|Request from telar.org/ })).toHaveLength(2);
  });
});

describe("one person", () => {
  it("deleted accounts are not listed and their page is 404", async () => {
    addUser(2, "deleted_at = '2026-12-01'");
    for (const userId of ["2", "99", "x", "1e0", "-1", "2.0"]) {
      const args = { request: new Request("https://c.test/"), context: contextValue(), params: { userId } } as never;
      await expect(personPage.loader(args)).rejects.toMatchObject({ status: 404 });
    }
    open("/admin/people");
    expect(await rowsOf("People")).toHaveLength(1);
  });

  it("gives access, and says so", async () => {
    addUser(2, "github_name = 'Ana'");
    open("/admin/people/2");
    fireEvent.click(await screen.findByRole("button", { name: "Give access" }));
    expect((await screen.findByRole("status")).textContent).toBe("Ana can now create and run courses.");
    expect(await rowsOf("Changes made by administrators")).toEqual([expect.stringMatching(/^Instructor access givenSuper/)]);
    expect(value("SELECT course_access FROM users WHERE id = 2")).toBe(1);
  });

  it("moves focus to the line that says what came of a change, and not on opening the page", async () => {
    addUser(2, "github_name = 'Ana'");
    open("/admin/people/2");
    await screen.findByRole("button", { name: "Give access" });
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Give access" }));
    const line = await screen.findByRole("status");
    await waitFor(() => expect(document.activeElement).toBe(line));
    fireEvent.click(await screen.findByRole("button", { name: "Remove access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove access" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Ana no longer has instructor access."));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("status")));
  });

  it("asks before removing access, with what it affects, and changes nothing on Cancel", async () => {
    addUser(2, "github_name = 'Ana', course_access = 1"); addSite(1, "kind = 'course'"); addSite(2, "parent_project_id = 1");
    run("INSERT INTO project_members (project_id, user_id, role) VALUES (1, 2, 'convenor')");
    open("/admin/people/2");
    fireEvent.click(await screen.findByRole("button", { name: "Remove access" }));
    const dialog = screen.getByRole("dialog", { name: "Remove instructor access?" });
    expect(dialog.textContent).toContain("Courses they own1Student sites in those courses1No other person is on the staff of these courses:Site 1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(value("SELECT course_access FROM users WHERE id = 2")).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove access" }));
    expect((await screen.findByRole("status")).textContent).toBe("Ana no longer has instructor access.");
    expect(value("SELECT course_access FROM users WHERE id = 2")).toBe(0);
  });

  it("says who acted first when another administrator did, and changes nothing", async () => {
    addUser(2, "github_name = 'Ana'"); addUser(3, "admin_since = '2026-02-01', admin_added_by = 1, github_name = 'Berta'");
    open("/admin/people/2");
    const button = await screen.findByRole("button", { name: "Give access" });
    run(`UPDATE users SET course_access = 1 WHERE id = 2;
      INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, created_at) VALUES (3, 'access_given', 'user', '2', '2026-12-20T00:00:00.000Z')`);
    fireEvent.click(button);
    expect((await screen.findByRole("status")).textContent).toBe("Berta already gave this access on Dec 20, 2026. Nothing was changed.");
    expect(value("SELECT count(*) FROM admin_actions")).toBe(1);
  });

  it("names nobody when the access came from the command line", async () => {
    addUser(2, "github_name = 'Ana'");
    open("/admin/people/2");
    const button = await screen.findByRole("button", { name: "Give access" });
    run(`UPDATE users SET course_access = 1 WHERE id = 2;
      INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, created_at) VALUES (1, 'access_removed', 'user', '2', '2026-12-20T00:00:00.000Z')`);
    fireEvent.click(button);
    expect((await screen.findByRole("status")).textContent).toBe("Ana already had instructor access. Nothing was changed.");
  });

  it("goes back to the list with a line when the person was deleted meanwhile", async () => {
    addUser(2);
    open("/admin/people/2");
    const button = await screen.findByRole("button", { name: "Give access" });
    run("UPDATE users SET deleted_at = '2026-12-01' WHERE id = 2");
    fireEvent.click(button);
    expect((await screen.findByRole("status")).textContent).toBe("That account was deleted. Nothing was changed.");
    expect(screen.queryByText("error page")).toBeNull();
  });

  it("answers 404 when the administrator's role was removed before the change, and changes nothing", async () => {
    addUser(2); addUser(3, "course_access = 1");
    const before = value("SELECT group_concat(id || course_access || coalesce(admin_since, '')) FROM users WHERE id > 1");
    for (const [userId, intent] of [["2", "give_access"], ["3", "remove_access"], ["2", "make_administrator"], ["2", "remove_administrator"]]) {
      run("UPDATE users SET admin_since = '2026-01-01' WHERE id = 1");
      const context = contextValue();
      run("UPDATE users SET admin_since = NULL WHERE id = 1");
      const request = new Request("https://c.test/", { method: "POST", body: new URLSearchParams({ intent }) });
      await expect(personPage.action({ request, context, params: { userId } } as never)).rejects.toMatchObject({ status: 404 });
    }
    expect(value("SELECT group_concat(id || course_access || coalesce(admin_since, '')) FROM users WHERE id > 1")).toBe(before);
  });

  it("answers 404, not a redirect, to a removed administrator whose form names no known change", async () => {
    addUser(2);
    run("UPDATE users SET admin_since = '2026-01-01' WHERE id = 1");
    const context = contextValue();
    run("UPDATE users SET admin_since = NULL WHERE id = 1");
    const request = new Request("https://c.test/", { method: "POST", body: new URLSearchParams({ intent: "nothing" }) });
    await expect(personPage.action({ request, context, params: { userId: "2" } } as never)).rejects.toMatchObject({ status: 404 });
  });

  it("says that only the latest 50 changes are shown when there are more", async () => {
    addUser(2);
    const entry = "INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, created_at) VALUES (1, 'access_given', 'user', '2', '2026-12-01');";
    run(entry.repeat(50));
    open("/admin/people/2");
    expect(await rowsOf("Changes made by administrators")).toHaveLength(50);
    expect(screen.queryByText("Only the latest 50 changes are shown.")).toBeNull();
    cleanup();
    run(entry);
    open("/admin/people/2");
    expect(await screen.findByText("Only the latest 50 changes are shown.")).toBeTruthy();
    expect(await rowsOf("Changes made by administrators")).toHaveLength(50);
  });

  it("makes and removes an administrator, offers neither for the superadmin, and sends someone who removes themselves to Start", async () => {
    addUser(2, "github_name = 'Ana'");
    open("/admin/people/2");
    fireEvent.click(await screen.findByRole("button", { name: "Make administrator" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Make administrator" }));
    expect((await screen.findByRole("status")).textContent).toBe("Ana is now an administrator.");
    adminId = 2;
    fireEvent.click(await screen.findByRole("button", { name: "Remove administrator" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove administrator" }));
    expect(await screen.findByText("start page")).toBeTruthy();
    expect(value("SELECT admin_since FROM users WHERE id = 2")).toBeNull();
    cleanup();
    adminId = 1;
    open("/admin/people/1");
    expect(await screen.findByText(/^Superadmin\. This role/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /administrator/i })).toBeNull();
  });
});

describe("the overview", () => {
  it("shows what waits, the figures, and activity without the item", async () => {
    addUser(2); addSite(1); addSite(2, "kind = 'course'");
    run(`INSERT INTO instructor_applications (id, user_id, name, email, plan, language, created_at) VALUES (4, 2, 'N', 'n@e.org', 'A seminar\nmore', 'en', '2026-01-20T00:00:00.000Z');
      INSERT INTO activity_log (project_id, actor_user_id, verb, entity_type, entity_label, created_at) VALUES (1, 2, 'edited', 'term', 'Hidden', '2026-01-20T00:00:00.000Z'), (1, NULL, 'odd', 'thing', 'Hidden', '2026-01-21T00:00:00.000Z')`);
    open("/admin");
    expect(await screen.findByRole("heading", { name: "To review (1)" })).toBeTruthy();
    expect(await rowsOf("To review")).toEqual(["InstructorA seminaruser2Jan 20, 2026Open"]);
    expect(screen.getByRole("link", { name: "Open A seminar" }).getAttribute("href")).toBe("/admin/review/application/4");
    expect(await rowsOf("Recent activity")).toEqual(["Site 1Changed the siteNot recordedJan 21, 2026", "Site 1Edited a glossary termuser2Jan 20, 2026"]);
    expect(screen.getByText("with 0 student sites")).toBeTruthy();
  });

  it("says when nothing waits", async () => {
    open("/admin");
    expect(await screen.findByText("Nothing to review.")).toBeTruthy();
  });
});

describe("dates", () => {
  it("are UTC days in the reader's language, and none for a value that is not a date", () => {
    const now = new Date("2026-12-29T00:30:00.000Z");
    expect(["2026-12-29", "2026-12-28T23:59:00.000Z", "2026-12-27", null, "x"].map((v) => dayLabel(v, "en", now))).toEqual(["Today", "Yesterday", "Dec 27, 2026", null, null]);
    expect(dayLabel("2026-12-28", "es", now)).toBe("Ayer");
    expect(dateLabel("2026-12-27", "es")).toBe("27 dic 2026");
  });
});
