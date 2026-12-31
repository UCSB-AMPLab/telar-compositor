/**
 * This file tests the `/account` loader — the dashboard loader that
 * shapes the user's project list, derives the convened-projects set,
 * and counts collaborator-role rows for the account-deletion modal.
 *
 * Loader derivations:
 *
 *   - convenedProjects: in-memory filter over the existing
 *     getUserProjectsWithStats result for userRole === "convenor",
 *     narrowed to { id, title }.
 *   - collaboratorCount: count of userRole === "collaborator" rows in
 *     the same result. Drives the modal body "removed from N collaborator
 *     projects" bullet.
 *
 * Both derivations MUST NOT introduce a new DB query — the existing
 * projectRows call is the single source of truth.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Module mocks (must precede the loader import)
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  getUserProjectsWithStatsMock: vi.fn(),
  /** The caller's memberships, which the loaders of a request share. */
  memberships: [] as unknown[],
  listUserInstallationsMock: vi.fn(async () => ({ installations: [] })),
  getLocaleMock: vi.fn(async () => "en"),
  decryptMock: vi.fn(async () => "token"),
  courseNamesQueryMock: vi.fn((_db: unknown, _ids: number[]) => []),
}));

vi.mock("~/lib/course-membership.server", async (importActual) => ({
  ...(await importActual<typeof import("~/lib/course-membership.server")>()),
  // The read is stood in for: the names answer for the ids it was asked for.
  courseNamesQuery: mocks.courseNamesQueryMock,
  courseNamesOf: () =>
    new Map(mocks.courseNamesQueryMock.mock.calls.at(-1)![1].map((id) => [id, `Course ${id}`])),
}));

vi.mock("~/lib/active-project.server", () => ({
  readLoaderSite: async () => ({ memberships: mocks.memberships, active: null, handoffSite: undefined }),
}));

vi.mock("~/lib/membership.server", () => ({
  PRESENCE_PALETTE: ["#E47A6F"],
  setUserPresenceColor: vi.fn(),
  // The ribbon's own reads are stood in for: `finish` answers what the test
  // queued as the list.
  projectStatsReads: (db: unknown, userId: number, base: unknown) => ({
    reads: [],
    finish: () => mocks.getUserProjectsWithStatsMock(db, userId, base),
  }),
  // The real predicate: the mock stands in for the queries, not for the
  // rule about which rows list.
  listableProjects: (rows: Array<{ userRole: string; parent_project_id: number | null }>) =>
    rows.filter((p) => !(p.userRole === "instructor" && p.parent_project_id != null)),
  requireOwner: vi.fn(),
  requireProjectMember: vi.fn(),
}));

vi.mock("~/lib/github.server", () => ({
  listUserInstallations: mocks.listUserInstallationsMock,
}));

vi.mock("~/i18n/i18next.server", () => ({
  getLocale: mocks.getLocaleMock,
}));

vi.mock("~/lib/crypto.server", () => ({
  decrypt: mocks.decryptMock,
}));

vi.mock("~/lib/import.server", () => ({
  deleteProjectCascade: vi.fn(),
}));

vi.mock("~/lib/db.server", () => ({
  // The loader's only direct query is `db.select(...).from(project_members)
  // .where(...).limit(1)` for the presence colour, sent in a batch whose first
  // answer is its rows: [] so currentPresenceColor falls back to null. The
  // batch also carries the course names and the latest application (the
  // `orderBy` chain), each answered with no rows.
  getDb: vi.fn(() => ({
    batch: vi.fn(async () => [[], [], []]),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => []),
          orderBy: vi.fn(() => ({ limit: vi.fn(async () => []) })),
        })),
      })),
    })),
  })),
}));

vi.mock("~/middleware/auth.server", () => ({
  userContext: Symbol("userContext"),
}));

import { loader } from "../app/routes/_app.account";
import { userContext as userContextStub } from "~/middleware/auth.server";

function makeContext(opts: { userId: number | null }) {
  const env = {
    DB: {} as unknown,
    SESSION_SECRET: "test-secret",
    ENCRYPTION_KEY: "test-key",
    GITHUB_APP_SLUG: "test-app",
  };
  return {
    get: (key: unknown) => {
      if (key !== userContextStub) return undefined;
      if (opts.userId === null) return null;
      return {
        id: opts.userId,
        github_id: 1,
        github_login: "tester",
        github_name: null,
        github_email: null,
        encrypted_access_token: "encrypted",
        created_at: null,
      };
    },
    cloudflare: { env },
  };
}

function makeGetRequest(query = ""): Request {
  return new Request(`https://example.workers.dev/account${query}`, { method: "GET" });
}

beforeEach(() => {
  vi.clearAllMocks();
});

/** What the loader finds for the caller: the memberships, and the list the ribbon's reads add up to. */
function queueProjects(rows: unknown[]) {
  mocks.memberships = rows;
  mocks.getUserProjectsWithStatsMock.mockReturnValue(rows);
}

// ---------------------------------------------------------------------------
// convenedProjects + collaboratorCount derivations
// ---------------------------------------------------------------------------

describe("/account loader — delete-account derivations", () => {
  it("empty projectRows → convenedProjects=[], collaboratorCount=0", async () => {
    queueProjects([]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      convenedProjects: { id: number; title: string }[];
      collaboratorCount: number;
    }>)({ request: makeGetRequest(), context: ctx });

    expect(data.convenedProjects).toEqual([]);
    expect(data.collaboratorCount).toBe(0);
  });

  it("mixed roles + collaborator_count → convenedProjects filters to collab-only convener rows; collaboratorCount=2", async () => {
    // Solo-cascade gate: fires only for convener projects
    // that have collaborators (orphaning hazard). Solo convener projects
    // are excluded from convenedProjects and counted separately as
    // soloConvenedCount.
    queueProjects([
      {
        id: 1,
        github_repo_full_name: "alice/site-one",
        userRole: "convenor",
        last_edited_at: 1000,
        collaborator_count: 1, // collab-bearing → in convenedProjects
      },
      {
        id: 2,
        github_repo_full_name: "alice/site-two",
        userRole: "convenor",
        last_edited_at: 900,
        collaborator_count: 0, // solo → soloConvenedCount
      },
      {
        id: 3,
        github_repo_full_name: "alice/site-three",
        userRole: "convenor",
        last_edited_at: 800,
        collaborator_count: 2, // collab-bearing → in convenedProjects
      },
      {
        id: 4,
        github_repo_full_name: "bob/site-four",
        userRole: "collaborator",
        last_edited_at: 700,
        collaborator_count: 3,
      },
      {
        id: 5,
        github_repo_full_name: "carol/site-five",
        userRole: "collaborator",
        last_edited_at: 600,
        collaborator_count: 1,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      convenedProjects: { id: number; title: string }[];
      soloConvenedCount: number;
      collaboratorCount: number;
    }>)({ request: makeGetRequest(), context: ctx });

    expect(data.convenedProjects).toHaveLength(2);
    expect(data.convenedProjects).toEqual([
      { id: 1, title: "alice/site-one" },
      { id: 3, title: "alice/site-three" },
    ]);
    expect(data.soloConvenedCount).toBe(1);
    expect(data.collaboratorCount).toBe(2);
    // Crucial: only one DB call to getUserProjectsWithStats — no extra
    // query introduced by the derivations.
    expect(mocks.getUserProjectsWithStatsMock).toHaveBeenCalledTimes(1);
  });

  it("convenedProjects items contain ONLY {id, title} keys (narrow payload)", async () => {
    queueProjects([
      {
        id: 42,
        github_repo_full_name: "owner/repo",
        userRole: "convenor",
        last_edited_at: 12345,
        collaborator_count: 9,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      convenedProjects: Record<string, unknown>[];
    }>)({ request: makeGetRequest(), context: ctx });

    expect(data.convenedProjects).toHaveLength(1);
    expect(Object.keys(data.convenedProjects[0]).sort()).toEqual([
      "id",
      "title",
    ]);
    expect(data.convenedProjects[0]).toEqual({ id: 42, title: "owner/repo" });
  });

  // -------------------------------------------------------------------------
  // Solo-convener auto-cascade derivation
  // -------------------------------------------------------------------------

  it("(a): mix of solo + collab convener projects — convenedProjects filtered to collab-bearing; soloConvenedCount = N", async () => {
    queueProjects([
      {
        id: 1,
        github_repo_full_name: "alice/with-collabs",
        userRole: "convenor",
        last_edited_at: 1000,
        collaborator_count: 4,
      },
      {
        id: 2,
        github_repo_full_name: "alice/solo-one",
        userRole: "convenor",
        last_edited_at: 900,
        collaborator_count: 0,
      },
      {
        id: 3,
        github_repo_full_name: "alice/solo-two",
        userRole: "convenor",
        last_edited_at: 800,
        collaborator_count: 0,
      },
      {
        id: 4,
        github_repo_full_name: "alice/solo-three",
        userRole: "convenor",
        last_edited_at: 700,
        collaborator_count: 0,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      convenedProjects: { id: number; title: string }[];
      soloConvenedCount: number;
    }>)({ request: makeGetRequest(), context: ctx });

    expect(data.convenedProjects).toEqual([
      { id: 1, title: "alice/with-collabs" },
    ]);
    expect(data.soloConvenedCount).toBe(3);
  });

  it("(b): only solo convener projects — convenedProjects = []; soloConvenedCount > 0", async () => {
    queueProjects([
      {
        id: 10,
        github_repo_full_name: "alice/solo-a",
        userRole: "convenor",
        last_edited_at: 500,
        collaborator_count: 0,
      },
      {
        id: 11,
        github_repo_full_name: "alice/solo-b",
        userRole: "convenor",
        last_edited_at: 400,
        collaborator_count: 0,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      convenedProjects: { id: number; title: string }[];
      soloConvenedCount: number;
    }>)({ request: makeGetRequest(), context: ctx });

    expect(data.convenedProjects).toEqual([]);
    expect(data.soloConvenedCount).toBe(2);
  });

  // -------------------------------------------------------------------------
  // Instructor rows in the caller's OWN project list (the danger zone's
  // collaborator-positive count filter). The filter is
  // `userRole === "collaborator"`, so an instructor-role membership is
  // already excluded by construction — this pins that as intentional
  // behaviour rather than an accidental omission that could regress.
  // -------------------------------------------------------------------------

  it("an instructor-role project (userRole='instructor') does not inflate collaboratorCount", async () => {
    queueProjects([
      {
        id: 1,
        github_repo_full_name: "alice/collab-site",
        userRole: "collaborator",
        last_edited_at: 1000,
        collaborator_count: 1,
      },
      {
        id: 2,
        github_repo_full_name: "bob/course-child-site",
        userRole: "instructor",
        last_edited_at: 900,
        collaborator_count: 0,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      collaboratorCount: number;
      convenedProjects: { id: number; title: string }[];
    }>)({ request: makeGetRequest(), context: ctx });

    // Only the one literal "collaborator" row counts.
    expect(data.collaboratorCount).toBe(1);
    // Instructor rows never appear in convenedProjects either — that
    // filter is userRole === "convenor", which an instructor is not.
    expect(data.convenedProjects).toEqual([]);
  });

  it("(c): no convener projects (collaborator-only or empty) — soloConvenedCount = 0", async () => {
    queueProjects([
      {
        id: 20,
        github_repo_full_name: "bob/team-a",
        userRole: "collaborator",
        last_edited_at: 300,
        collaborator_count: 5,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      convenedProjects: { id: number; title: string }[];
      soloConvenedCount: number;
    }>)({ request: makeGetRequest(), context: ctx });

    expect(data.convenedProjects).toEqual([]);
    expect(data.soloConvenedCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// removeProjectId derivation — StepConnect's Unlink control deep-links here
// via ?remove=<id> so the row's removal confirmation opens on arrival. The
// id is only trusted when it names a row already scoped to this user by
// listableProjects; anything else (garbage, someone else's project) resolves
// to null rather than erroring.
// ---------------------------------------------------------------------------

describe("/account loader — removeProjectId derivation", () => {
  it("?remove=7 matching an owned row yields removeProjectId: 7", async () => {
    queueProjects([
      {
        id: 7,
        github_repo_full_name: "alice/site-a",
        userRole: "convenor",
        last_edited_at: 1000,
        collaborator_count: 0,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      removeProjectId: number | null;
    }>)({ request: makeGetRequest("?remove=7"), context: ctx });

    expect(data.removeProjectId).toBe(7);
  });

  it("?remove=<id not among the user's rows> yields removeProjectId: null", async () => {
    queueProjects([
      {
        id: 7,
        github_repo_full_name: "alice/site-a",
        userRole: "convenor",
        last_edited_at: 1000,
        collaborator_count: 0,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      removeProjectId: number | null;
    }>)({ request: makeGetRequest("?remove=999"), context: ctx });

    expect(data.removeProjectId).toBeNull();
  });

  it("garbage ?remove= value yields removeProjectId: null", async () => {
    queueProjects([
      {
        id: 7,
        github_repo_full_name: "alice/site-a",
        userRole: "convenor",
        last_edited_at: 1000,
        collaborator_count: 0,
      },
    ]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      removeProjectId: number | null;
    }>)({ request: makeGetRequest("?remove=not-a-number"), context: ctx });

    expect(data.removeProjectId).toBeNull();
  });

  it("no ?remove= param yields removeProjectId: null", async () => {
    queueProjects([]);
    const ctx = makeContext({ userId: 7 });

    const data = await (loader as unknown as (a: unknown) => Promise<{
      removeProjectId: number | null;
    }>)({ request: makeGetRequest(), context: ctx });

    expect(data.removeProjectId).toBeNull();
  });
});

describe("/account loader — course marker", () => {
  it("names the course of a site enrolled in one, once per course, and leaves other sites unmarked", async () => {
    queueProjects([
      { id: 1, github_repo_full_name: "org/group-a", userRole: "convenor", last_edited_at: null, collaborator_count: 0, parent_project_id: 9 },
      { id: 2, github_repo_full_name: "org/group-b", userRole: "convenor", last_edited_at: null, collaborator_count: 0, parent_project_id: 9 },
      { id: 3, github_repo_full_name: "org/own", userRole: "convenor", last_edited_at: null, collaborator_count: 0, parent_project_id: null },
    ]);
    const data = await (loader as unknown as (a: unknown) => Promise<{
      projects: { id: number; courseName: string | null }[];
    }>)({ request: makeGetRequest(), context: makeContext({ userId: 7 }) });

    expect(data.projects.map((p) => [p.id, p.courseName])).toEqual([[1, "Course 9"], [2, "Course 9"], [3, null]]);
    expect(mocks.courseNamesQueryMock).toHaveBeenCalledTimes(1);
    expect(mocks.courseNamesQueryMock.mock.calls[0][1]).toEqual([9]);
  });
});
