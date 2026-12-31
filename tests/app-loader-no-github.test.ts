/**
 * The `/_app` layout loader's request-path GitHub discipline.
 *
 * The loader reads GitHub-derived status (repo availability, head divergence,
 * upgrade, a failed check, a first publish) from the D1 `gh_*` cache columns
 * and makes no per-navigation GitHub calls. The only GitHub call permitted on
 * the request path is the global latest-tag fetch, and only when the tag
 * cache is cold and the route is gated (fail-closed upgrade gate).
 *
 * Every server-only dependency the loader touches (membership, session,
 * crypto, db) is mocked, and so are the GitHub-touching modules
 * (`~/lib/github.server`, `~/lib/sync.server`, and `fetchLatestRelease` from
 * `~/lib/upgrade.server`), with spies that record any call.
 * `~/lib/github-status.server` and `compareTelarVersion` run for real, so the
 * cache derivation and the version comparison are the ones the app uses.
 *
 * Case (a): warm tag cache + warm gh_* cache → the loader returns with zero
 *   GitHub calls, and `headDiverged` equals `deriveHeadDiverged`.
 * Case (b): cold tag cache + /publish + convenor + below-latest version
 *   → exactly one allowed `fetchLatestRelease` and a thrown redirect to /upgrade.
 * Cases (c) to (i): who is redirected and who is not, and what a failed or
 *   successful latest-tag lookup leaves in `releaseUnknown`.
 * Cases (j) to (l): a failed check against the local head is `checkFailed`
 *   and not `headDiverged`, one recorded against an earlier head has lapsed,
 *   and no recorded head is the first publish.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { deriveHeadDiverged, __resetTagCacheForTest, getCachedLatestTag } from "~/lib/github-status.server";

// ---------------------------------------------------------------------------
// Module mocks (must precede the loader import)
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  // GitHub-touching fns — any call here is a request-path GitHub hit.
  getRepoHeadMock: vi.fn(async () => "remote-sha"),
  checkRepoAvailabilityMock: vi.fn(async () => ({ availability: "available" as const, canonicalFullName: null })),
  computeFullSyncDiffMock: vi.fn(async () => ({})),
  hasDivergentChangesMock: vi.fn(() => false),
  fetchLatestReleaseMock: vi.fn(async () => ({ tagName: "v9.9.9" })),
  // membership / session / crypto
  getUserProjectsMock: vi.fn(async () => [] as unknown[]),
  getUserRoleMock: vi.fn(async (): Promise<string | null> => "convenor"),
  assignPresenceColorMock: vi.fn(async () => "#E47A6F"),
  resolveActiveProjectMock: vi.fn(async () => null as unknown),
  decryptMock: vi.fn(async () => "decrypted-token"),
  getSessionMock: vi.fn(async () => ({ get: () => 1 })),
}));

vi.mock("~/lib/github.server", () => ({
  getRepoHead: mocks.getRepoHeadMock,
  checkRepoAvailability: mocks.checkRepoAvailabilityMock,
}));

vi.mock("~/lib/sync.server", () => ({
  computeFullSyncDiff: mocks.computeFullSyncDiffMock,
  hasDivergentChanges: mocks.hasDivergentChangesMock,
}));

// Keep compareTelarVersion (and everything else) real; only spy fetchLatestRelease.
vi.mock("~/lib/upgrade.server", async (importActual) => {
  const actual = await importActual<typeof import("~/lib/upgrade.server")>();
  return { ...actual, fetchLatestRelease: mocks.fetchLatestReleaseMock };
});

vi.mock("~/lib/membership.server", () => ({
  getUserProjects: mocks.getUserProjectsMock,
  getUserRole: mocks.getUserRoleMock,
  resolveActiveProject: mocks.resolveActiveProjectMock,
  assignPresenceColor: mocks.assignPresenceColorMock,
  hasCourseStanding: () => false,
  // The project row the fake database holds, under the role and site the
  // membership list names.
  activeProjectOf: async (
    _db: unknown,
    memberships: Array<{ id: number; userRole: string }>,
    siteId: number | undefined,
  ) => {
    if (memberships.length === 0) return null;
    const active = memberships.find((p) => p.id === Number(siteId)) ?? memberships[0];
    return { project: rowsByTable.projects?.[0], userRole: active.userRole };
  },
  // The real predicate: the mock stands in for the queries, not for the
  // rule about which rows list.
  listableProjects: (rows: Array<{ userRole: string; parent_project_id: number | null }>) =>
    rows.filter((p) => !(p.userRole === "instructor" && p.parent_project_id != null)),
}));

vi.mock("~/lib/session.server", () => ({
  createSessionStorage: vi.fn(() => ({ getSession: mocks.getSessionMock })),
}));

vi.mock("~/lib/crypto.server", () => ({
  decrypt: mocks.decryptMock,
}));

vi.mock("~/middleware/auth.server", () => ({
  authMiddleware: vi.fn(),
  userContext: Symbol("userContext"),
}));

// Drizzle table objects carry their SQLite name on Symbol.for("drizzle:Name").
const DRIZZLE_NAME_SYMBOL = Symbol.for("drizzle:Name");
function tableName(t: unknown): string {
  const name = (t as Record<symbol, unknown>)[DRIZZLE_NAME_SYMBOL];
  return typeof name === "string" ? name : "unknown";
}

// Per-table row fixtures the db mock returns. Mutated per-test.
let rowsByTable: Record<string, unknown[]> = {};

vi.mock("~/lib/db.server", () => {
  // A select builder that resolves (await) to the rows for whichever table
  // .from(table) names. Supports the chains the loader uses:
  //   .from(t).where(...)                      → awaited array
  //   .from(t).where(...).limit(n)             → awaited array
  //   .from(t).innerJoin(...).where(...)       → awaited array
  function makeSelectBuilder() {
    let table = "unknown";
    const result = () => rowsByTable[table] ?? [];
    const builder: Record<string, unknown> = {
      from: (t: unknown) => {
        table = tableName(t);
        return builder;
      },
      innerJoin: () => builder,
      where: () => builder,
      limit: () => builder,
      groupBy: () => builder,
      then: (resolve: (v: unknown[]) => unknown) => resolve(result()),
    };
    return builder;
  }
  function makeUpdateBuilder() {
    const builder: Record<string, unknown> = {
      set: () => builder,
      where: () => Promise.resolve(undefined),
    };
    return builder;
  }
  return {
    getDb: vi.fn(() => ({
      select: vi.fn(() => makeSelectBuilder()),
      update: vi.fn(() => makeUpdateBuilder()),
      batch: vi.fn(async (queries: unknown[]) => Promise.all(queries)),
    })),
  };
});

import { loader } from "../app/routes/_app";
import { userContext as userContextStub } from "~/middleware/auth.server";

function makeContext(LOAD?: unknown) {
  const env = {
    DB: {} as unknown,
    SESSION_SECRET: "test-secret",
    ENCRYPTION_KEY: "test-key",
    ENVIRONMENT: "test",
    LOAD,
  };
  return {
    get: (key: unknown) =>
      key === userContextStub
        ? {
            id: 1,
            github_id: 1,
            github_login: "tester",
            github_name: null,
            github_email: null,
            encrypted_access_token: "encrypted",
          }
        : undefined,
    cloudflare: { env },
  };
}

function makeRequest(path: string): Request {
  return new Request(`https://example.workers.dev${path}`, { method: "GET" });
}

function invoke(request: Request, LOAD?: unknown) {
  return (loader as unknown as (a: unknown) => Promise<Record<string, unknown>>)({
    request,
    context: makeContext(LOAD),
  });
}

const PROJECT_ROW = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  head_sha: "local-sha",
  github_repo_full_name: "alice/site",
  github_pages_url: "https://alice.example/site",
  gh_repo_available: 1,
  gh_remote_head_sha: "remote-sha",
  gh_diverged: 1,
  gh_diverged_against_sha: "local-sha",
  gh_checked_at: new Date().toISOString(),
  ...overrides,
});

function noGithubCalls(): boolean {
  return (
    mocks.getRepoHeadMock.mock.calls.length === 0 &&
    mocks.checkRepoAvailabilityMock.mock.calls.length === 0 &&
    mocks.computeFullSyncDiffMock.mock.calls.length === 0 &&
    mocks.fetchLatestReleaseMock.mock.calls.length === 0
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetTagCacheForTest();
  rowsByTable = {};
});

describe("/_app loader — request-path GitHub discipline", () => {
  it("(a) warm tag cache + warm gh_* cache: no GitHub call; headDiverged = deriveHeadDiverged", async () => {
    // Warm the in-isolate tag cache so the loader's warm read short-circuits.
    await getCachedLatestTag("token", Date.now()); // primes _tagCache
    expect(mocks.fetchLatestReleaseMock).toHaveBeenCalledTimes(1); // the priming call only
    mocks.fetchLatestReleaseMock.mockClear();

    const projectRow = PROJECT_ROW();
    rowsByTable = {
      projects: [projectRow],
      project_members: [
        // Fields used by the member join query + by the grouped count query.
        { userId: 1, role: "convenor", githubId: 1, username: "tester", name: null, welcomedAt: "x", contributions: null, project_id: 1, n: 1 },
      ],
      project_config: [{ telar_version: "1.0.0", url: "https://alice.example", baseurl: "/site" }],
      // last_published_at null → cheap-count Promise.all branch is skipped.
    };
    // getUserProjects returns the active project so activeProjectId resolves
    // and is non-null; session.get returns 1.
    mocks.getUserProjectsMock.mockResolvedValue([
      { id: 1, github_repo_full_name: "alice/site", userRole: "convenor", user_id: 1 },
    ]);

    const data = await invoke(makeRequest("/dashboard"));

    expect(noGithubCalls()).toBe(true);
    expect(data.headDiverged).toBe(deriveHeadDiverged(projectRow, projectRow.head_sha));
    expect(data.headDiverged).toBe(true);
    expect(data.repoUnavailable).toBe(false);
    expect(data.repoFullName).toBe("alice/site");
    expect(data.activeProjectId).toBe(1);
    // pagesUrl derived from config url+baseurl, lazy-healed.
    expect(data.pagesUrl).toBe("https://alice.example/site");
  });

  it("(b) cold tag cache + /publish + convenor + below-latest version: one allowed fetch, redirect to /upgrade", async () => {
    // Tag cache is cold (reset in beforeEach). Site version below v9.9.9.
    rowsByTable = {
      projects: [PROJECT_ROW()],
      project_members: [
        // Fields used by the member join query + by the grouped count query.
        { userId: 1, role: "convenor", githubId: 1, username: "tester", name: null, welcomedAt: "x", contributions: null, project_id: 1, n: 1 },
      ],
      project_config: [{ telar_version: "1.0.0", url: "https://alice.example", baseurl: "/site" }],
    };
    mocks.getUserProjectsMock.mockResolvedValue([
      { id: 1, github_repo_full_name: "alice/site", userRole: "convenor", user_id: 1 },
    ]);
    mocks.getUserRoleMock.mockResolvedValue("convenor");

    let thrown: unknown;
    try {
      await invoke(makeRequest("/publish"));
    } catch (err) {
      thrown = err;
    }

    // One allowed GitHub fetch: the cold-cache, gated-route tag fetch.
    expect(mocks.fetchLatestReleaseMock).toHaveBeenCalledTimes(1);
    // No other GitHub call snuck onto the request path.
    expect(mocks.getRepoHeadMock).not.toHaveBeenCalled();
    expect(mocks.checkRepoAvailabilityMock).not.toHaveBeenCalled();
    expect(mocks.computeFullSyncDiffMock).not.toHaveBeenCalled();

    expect(thrown).toBeInstanceOf(Response);
    const res = thrown as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(`/upgrade?from=${encodeURIComponent("/publish")}`);
  });

  // A collaborator whose upgrade the installation's missing workflows:write
  // permission would refuse is never sent to /upgrade. On /objects nobody is
  // redirected any more (see (d)); what this pins is that the loader still
  // reports the state, since the Upload tab reads upgradeAwaitsConvenor to
  // name whom to ask. See (e) for /publish.
  it("(c) cold tag cache + /objects + collaborator + gh_workflows_write_missing=1 + below-latest version: no redirect, upgradeAwaitsConvenor true", async () => {
    rowsByTable = {
      projects: [PROJECT_ROW({ gh_workflows_write_missing: 1 })],
      project_members: [
        { userId: 1, role: "collaborator", githubId: 1, username: "tester", name: null, welcomedAt: "x", contributions: null, project_id: 1, n: 1 },
      ],
      // Below MIN_SUPPORTED_VERSION (v0.9.0-beta) as well as below the
      // fixture's latest tag (v9.9.9) — needsUpgrade must be true for
      // upgradeAwaitsConvenor's own `needsUpgrade &&` clause to matter.
      project_config: [{ telar_version: "0.5.0", url: "https://alice.example", baseurl: "/site" }],
    };
    mocks.getUserProjectsMock.mockResolvedValue([
      { id: 1, github_repo_full_name: "alice/site", userRole: "collaborator", user_id: 1 },
    ]);
    mocks.getUserRoleMock.mockResolvedValue("collaborator");

    const data = await invoke(makeRequest("/objects"));

    // No redirect was thrown — invoke() would have rejected past this point
    // otherwise, since a throw inside the loader propagates out of invoke().
    expect(data.needsUpgrade).toBe(true);
    expect(data.upgradeAwaitsConvenor).toBe(true);
  });

  // Objects is not refused as a page: browsing and editing do not depend on
  // the framework, and the one act there that does — uploading — is refused
  // by its own action (readUploadRefusal). The page still checks the version on
  // a cold cache, because the Upload tab reads needsUpgrade to say so before
  // anyone tries.
  it("(d) same project, but convenor on /objects: not redirected, and the version is still read", async () => {
    rowsByTable = {
      projects: [PROJECT_ROW({ gh_workflows_write_missing: 1 })],
      project_members: [
        { userId: 1, role: "convenor", githubId: 1, username: "tester", name: null, welcomedAt: "x", contributions: null, project_id: 1, n: 1 },
      ],
      project_config: [{ telar_version: "0.5.0", url: "https://alice.example", baseurl: "/site" }],
    };
    mocks.getUserProjectsMock.mockResolvedValue([
      { id: 1, github_repo_full_name: "alice/site", userRole: "convenor", user_id: 1 },
    ]);
    mocks.getUserRoleMock.mockResolvedValue("convenor");

    const data = await invoke(makeRequest("/objects"));

    expect(mocks.fetchLatestReleaseMock).toHaveBeenCalledTimes(1);
    expect(data.needsUpgrade).toBe(true);
    expect(data.upgradeAwaitsConvenor).toBe(false);
  });

  // This collaborator has nothing to do on
  // /publish — sent back to /objects (where disabled controls explain why),
  // never to /upgrade, an upgrade they cannot complete.
  it("(e) same project, /publish instead: redirected to /objects, not /upgrade", async () => {
    rowsByTable = {
      projects: [PROJECT_ROW({ gh_workflows_write_missing: 1 })],
      project_members: [
        { userId: 1, role: "collaborator", githubId: 1, username: "tester", name: null, welcomedAt: "x", contributions: null, project_id: 1, n: 1 },
      ],
      project_config: [{ telar_version: "0.5.0", url: "https://alice.example", baseurl: "/site" }],
    };
    mocks.getUserProjectsMock.mockResolvedValue([
      { id: 1, github_repo_full_name: "alice/site", userRole: "collaborator", user_id: 1 },
    ]);
    mocks.getUserRoleMock.mockResolvedValue("collaborator");

    let thrown: unknown;
    try {
      await invoke(makeRequest("/publish"));
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(Response);
    const res = thrown as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/objects");
  });

  // A failed lookup is unknown, not "no upgrade needed". Publish
  // opens with its button disabled instead of redirecting, because the
  // upgrade page cannot say what the site would be upgraded to either.
  function convenorOnVersionedSite(telarVersion: string | null = "1.0.0") {
    rowsByTable = {
      projects: [PROJECT_ROW()],
      project_members: [
        { userId: 1, role: "convenor", githubId: 1, username: "tester", name: null, welcomedAt: "x", contributions: null, project_id: 1, n: 1 },
      ],
      project_config: [{ telar_version: telarVersion, url: "https://alice.example", baseurl: "/site" }],
    };
    mocks.getUserProjectsMock.mockResolvedValue([
      { id: 1, github_repo_full_name: "alice/site", userRole: "convenor", user_id: 1 },
    ]);
    mocks.getUserRoleMock.mockResolvedValue("convenor");
  }

  it("(f) cold tag cache + /publish + a lookup that fails: no redirect, releaseUnknown", async () => {
    convenorOnVersionedSite();
    mocks.fetchLatestReleaseMock.mockRejectedValueOnce(new Error("GitHub API error fetching latest release: 502"));

    const data = await invoke(makeRequest("/publish"));

    expect(mocks.fetchLatestReleaseMock).toHaveBeenCalledTimes(1);
    expect(data.releaseUnknown).toBe(true);
    expect(data.needsUpgrade).toBe(false);
    expect(data.latestTelarTag).toBeNull();
  });

  it("(g) a failure already in the cache reaches the loader's warm read", async () => {
    convenorOnVersionedSite();
    mocks.fetchLatestReleaseMock.mockRejectedValueOnce(new Error("GitHub API error fetching latest release: 502"));
    await getCachedLatestTag("token", Date.now()); // records the failure
    mocks.fetchLatestReleaseMock.mockClear();

    const data = await invoke(makeRequest("/publish"));

    expect(mocks.fetchLatestReleaseMock).not.toHaveBeenCalled();
    expect(data.releaseUnknown).toBe(true);
  });

  it("(h) a failed lookup on a site with no recorded version is not unknown", async () => {
    convenorOnVersionedSite(null);
    mocks.fetchLatestReleaseMock.mockRejectedValueOnce(new Error("GitHub API error fetching latest release: 502"));

    const data = await invoke(makeRequest("/publish"));

    expect(data.releaseUnknown).toBe(false);
  });

  it("(i) a successful lookup leaves releaseUnknown false", async () => {
    convenorOnVersionedSite("9.9.9");

    const data = await invoke(makeRequest("/publish"));

    expect(mocks.fetchLatestReleaseMock).toHaveBeenCalledTimes(1);
    expect(data.releaseUnknown).toBe(false);
    expect(data.needsUpgrade).toBe(false);
  });
});

describe("/_app loader — the failed check and the first publish, read from the cache", () => {
  function onProject(overrides: Record<string, unknown>) {
    rowsByTable = {
      projects: [PROJECT_ROW(overrides)],
      project_members: [
        { userId: 1, role: "convenor", githubId: 1, username: "tester", name: null, welcomedAt: "x", contributions: null, project_id: 1, n: 1 },
      ],
      project_config: [{ telar_version: "1.0.0", url: "https://alice.example", baseurl: "/site" }],
    };
    mocks.getUserProjectsMock.mockResolvedValue([
      { id: 1, github_repo_full_name: "alice/site", userRole: "convenor", user_id: 1 },
    ]);
  }

  it("(j) a failed check against the local head is checkFailed and not headDiverged", async () => {
    onProject({ gh_diverged: 2 });
    const data = await invoke(makeRequest("/dashboard"));
    expect(data.checkFailed).toBe(true);
    expect(data.headDiverged).toBe(false);
    expect(data.firstPublish).toBe(false);
    expect(noGithubCalls()).toBe(true);
  });

  it("(k) a failed check recorded against an earlier head has lapsed", async () => {
    onProject({ gh_diverged: 2, gh_diverged_against_sha: "an-earlier-sha" });
    expect((await invoke(makeRequest("/dashboard"))).checkFailed).toBe(false);
  });

  it("(l) no recorded head is the first publish", async () => {
    onProject({ head_sha: null, gh_diverged: 0, gh_diverged_against_sha: null });
    const data = await invoke(makeRequest("/dashboard"));
    expect(data.firstPublish).toBe(true);
    expect(data.checkFailed).toBe(false);
  });
});

describe("/_app loader — a database that refuses work", () => {
  it("still answers, and an overload in the layout's own catch counts once", async () => {
    const told: unknown[] = [];
    const LOAD = { idFromName: () => "id", get: () => ({ report: async (r: unknown) => { told.push(r); } }) };
    const overload = new Error("Failed query", { cause: new Error("D1_ERROR: D1 DB is overloaded.") });
    mocks.getUserProjectsMock.mockRejectedValueOnce(overload);
    expect(await invoke(makeRequest("/dashboard"), LOAD)).toMatchObject({ headDiverged: false });
    expect(told).toEqual([{ kind: "refused" }]);

    mocks.getUserProjectsMock.mockRejectedValueOnce(new Error("GitHub is down"));
    await invoke(makeRequest("/dashboard"), LOAD);
    expect(told).toHaveLength(1);
  });
});
