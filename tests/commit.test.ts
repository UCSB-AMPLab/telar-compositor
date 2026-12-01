/**
 * This file tests the GitHub commit and Actions helpers in commit.server.ts,
 * plus the GraphQL transport in github.server.ts that they all travel on.
 *
 * Covers: the atomic multi-file commit and its deletion-existence probe, stale
 * head detection, the Google Sheets config helpers, Pages URL verification and
 * enablement, workflow dispatch and its unnamed-run fallbacks, the run and job
 * readers, the build-phase mapping, and the classification that decides which
 * GraphQL failures a caller is allowed to retry.
 *
 * Everything here runs against a mocked global fetch, so the real request
 * shapes — URLs, headers, GraphQL bodies — are what the assertions see.
 *
 * @version v1.5.7-beta
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  commitFilesToRepo,
  disableGoogleSheetsInConfig,
  isGoogleSheetsEnabled,
  getJobSteps,
  mapStepsToBuildPhases,
  listWorkflowRunsBySha,
  verifySiteUrl,
  enableGitHubPages,
  StaleHeadError,
  BUILD_PHASES,
  dispatchWorkflow,
  getLatestWorkflowRun,
  getWorkflowRun,
  isRepoPrivate,
  type DispatchResult,
} from "~/lib/commit.server";
import {
  graphqlGitHub,
  githubHeaders,
  GitHubTransientError,
} from "~/lib/github.server";

const TOKEN = "test-token-xyz";
const OWNER = "testuser";
const REPO = "my-telar-site";
const BRANCH = "main";

// ---------------------------------------------------------------------------
// Fetch mock helpers
// ---------------------------------------------------------------------------

function makeRestFetch(body: unknown, status = 200) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

function makeGraphqlFetch(responses: unknown[]) {
  let call = 0;
  return vi.fn().mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => responses[call++],
  }));
}

/**
 * Builds a CheckPaths response for `paths`, treating everything in `absent`
 * as missing from the tree at the expected head.
 */
function makePathExistenceResponse(paths: string[], absent: string[] = []) {
  const repository: Record<string, { __typename: string } | null> = {};
  paths.forEach((path, i) => {
    repository[`p${i}`] = absent.includes(path) ? null : { __typename: "Blob" };
  });
  return { data: { repository } };
}

// ---------------------------------------------------------------------------
// graphqlGitHub tests
// ---------------------------------------------------------------------------

describe("graphqlGitHub", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("Test 1: sends POST to https://api.github.com/graphql with Authorization header and body", async () => {
    globalThis.fetch = makeRestFetch({ data: { result: "ok" } });

    await graphqlGitHub(TOKEN, "query { viewer { login } }", { foo: "bar" });

    const [url, opts] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.github.com/graphql");
    expect(opts.method).toBe("POST");
    const headers = opts.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(`Bearer ${TOKEN}`);
    const body = JSON.parse(opts.body as string);
    expect(body.query).toBe("query { viewer { login } }");
    expect(body.variables).toEqual({ foo: "bar" });
  });

  it("Test 2: throws on non-OK response with status code in error message", async () => {
    globalThis.fetch = makeRestFetch({}, 401);

    await expect(
      graphqlGitHub(TOKEN, "query { viewer { login } }", {})
    ).rejects.toThrow("401");
  });

  it("Test 3: throws on GraphQL errors array in response body", async () => {
    globalThis.fetch = makeRestFetch({
      data: null,
      errors: [{ message: "Field 'foo' doesn't exist on type 'Query'" }],
    });

    await expect(
      graphqlGitHub(TOKEN, "query { foo }", {})
    ).rejects.toThrow("Field 'foo' doesn't exist");
  });

  // The upgrade's workflow commit retries on a server error and on nothing
  // else, and it decides by class rather than by message text. The three cases
  // below are the whole basis of that decision.
  it("Test 3a: a 5xx throws GitHubTransientError carrying the status", async () => {
    globalThis.fetch = makeRestFetch({}, 503);

    const err = await graphqlGitHub(TOKEN, "query { viewer { login } }", {}).catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(GitHubTransientError);
    expect((err as GitHubTransientError).status).toBe(503);
    expect((err as Error).message).toBe("GitHub GraphQL error: 503");
  });

  it("Test 3b: a 4xx throws a plain Error, not the transient class", async () => {
    globalThis.fetch = makeRestFetch({}, 422);

    const err = await graphqlGitHub(TOKEN, "query { viewer { login } }", {}).catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(GitHubTransientError);
    expect((err as Error).message).toBe("GitHub GraphQL error: 422");
  });

  it("Test 3c: a 200 carrying errors throws the plain GraphQL error", async () => {
    globalThis.fetch = makeRestFetch({
      data: null,
      errors: [{ message: "Something is wrong with your query" }],
    });

    const err = await graphqlGitHub(TOKEN, "query { foo }", {}).catch((e: unknown) => e);

    expect(err).not.toBeInstanceOf(GitHubTransientError);
    expect((err as Error).message).toBe("GraphQL: Something is wrong with your query");
  });
});

// ---------------------------------------------------------------------------
// githubHeaders tests (exported now)
// ---------------------------------------------------------------------------

describe("githubHeaders", () => {
  it("returns headers with Authorization Bearer and X-GitHub-Api-Version", () => {
    const headers = githubHeaders(TOKEN);
    expect(headers["Authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
  });
});

// ---------------------------------------------------------------------------
// commitFilesToRepo tests
// ---------------------------------------------------------------------------

const HEAD_OID_RESPONSE = {
  data: {
    repository: {
      ref: {
        target: { oid: "abc123deadbeef" },
      },
    },
  },
};

const COMMIT_RESPONSE = {
  data: {
    createCommitOnBranch: {
      commit: {
        oid: "def456newsha",
        url: "https://github.com/testuser/my-site/commit/def456",
      },
    },
  },
};

describe("commitFilesToRepo", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("Test 4: calls graphqlGitHub twice — first for HEAD OID, then for createCommitOnBranch", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    await commitFilesToRepo(TOKEN, OWNER, REPO, BRANCH, [
      { path: "objects.csv", content: "object_id\nobj-001" },
    ], "chore: update objects");

    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
    const firstBody = JSON.parse((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
    const secondBody = JSON.parse((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body);
    expect(firstBody.query).toContain("GetHeadOid");
    expect(secondBody.query).toContain("CreateCommit");
  });

  it("Test 5: mutation input includes base64-encoded contents, file paths, and HEAD OID", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    const content = "object_id\nobj-001";
    await commitFilesToRepo(TOKEN, OWNER, REPO, BRANCH, [
      { path: "telar-content/spreadsheets/objects.csv", content },
    ], "chore: update");

    const secondCall = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1];
    const body = JSON.parse(secondCall.body);
    const input = body.variables.input;

    expect(input.expectedHeadOid).toBe("abc123deadbeef");
    expect(input.fileChanges.additions).toHaveLength(1);
    expect(input.fileChanges.additions[0].path).toBe("telar-content/spreadsheets/objects.csv");
    // Verify base64 encoding
    const decoded = atob(input.fileChanges.additions[0].contents);
    expect(decoded).toContain("object_id");
  });

  it("Test 6: returns { newHeadSha } from mutation response commit.oid", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    const result = await commitFilesToRepo(TOKEN, OWNER, REPO, BRANCH, [
      { path: "objects.csv", content: "test" },
    ], "test commit");

    expect(result.newHeadSha).toBe("def456newsha");
  });

  it("Test 7: Spanish characters produce valid base64 (no btoa error)", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    const spanishContent = "object_id,title\nobj-001,Ánfora de terracota con decoración en añil";

    await expect(
      commitFilesToRepo(TOKEN, OWNER, REPO, BRANCH, [
        { path: "objects.csv", content: spanishContent },
      ], "chore: add Spanish object")
    ).resolves.toBeDefined();

    // Verify the base64 round-trips correctly
    const secondCall = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1];
    const body = JSON.parse(secondCall.body);
    const base64Contents = body.variables.input.fileChanges.additions[0].contents;
    // Decode using the same UTF-8 pattern
    const decoded = decodeURIComponent(escape(atob(base64Contents)));
    expect(decoded).toContain("Ánfora");
    expect(decoded).toContain("añil");
  });

  it("Test 8: propagates GraphQL error with 'Expected HEAD' message as StaleHeadError", async () => {
    const staleResponse = {
      data: null,
      errors: [{ message: "Expected HEAD of main to be abc123 but got xyz789" }],
    };

    let call = 0;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      const responses = [HEAD_OID_RESPONSE, staleResponse];
      return {
        ok: true,
        status: 200,
        json: async () => responses[call++],
      };
    });

    await expect(
      commitFilesToRepo(TOKEN, OWNER, REPO, BRANCH, [
        { path: "objects.csv", content: "test" },
      ], "stale commit")
    ).rejects.toBeInstanceOf(StaleHeadError);
  });

  it("Test 9a: mutation input includes fileChanges.deletions when deletions parameter is provided", async () => {
    const dels = ["_layouts/deprecated.html", "_includes/old-nav.html"];
    globalThis.fetch = makeGraphqlFetch([
      HEAD_OID_RESPONSE,
      makePathExistenceResponse(dels),
      COMMIT_RESPONSE,
    ]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "objects.csv", content: "object_id\nobj-001" }],
      "upgrade: remove deprecated layout",
      undefined,
      dels,
    );

    const secondBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[2][1].body
    );
    const fileChanges = secondBody.variables.input.fileChanges;
    expect(fileChanges.deletions).toBeDefined();
    expect(fileChanges.deletions).toHaveLength(2);
    expect(fileChanges.deletions[0]).toEqual({ path: "_layouts/deprecated.html" });
    expect(fileChanges.deletions[1]).toEqual({ path: "_includes/old-nav.html" });
  });

  it("Test 9b: mutation input omits fileChanges.deletions when deletions parameter is undefined", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "objects.csv", content: "object_id\nobj-001" }],
      "chore: update objects",
    );

    const secondBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body
    );
    const fileChanges = secondBody.variables.input.fileChanges;
    expect(fileChanges.deletions).toBeUndefined();
  });

  it("Test 9c: object-delete pattern — CSV update + orphan image deletions in one commit, no body", async () => {
    // Regression for the _app.objects.$objectId.tsx delete intent, which used
    // to pass the deletions array into the messageBody slot (slot 7), leaving
    // fileChanges.deletions empty. Orphan image files stayed in the repo.
    const orphanFiles = [
      "telar-content/objects/obj-001/obj-001.jpg",
      "telar-content/objects/obj-001/iiif/info.json",
      "telar-content/objects/obj-001/iiif/full/full/0/default.jpg",
    ];

    globalThis.fetch = makeGraphqlFetch([
      HEAD_OID_RESPONSE,
      makePathExistenceResponse(orphanFiles),
      COMMIT_RESPONSE,
    ]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "telar-content/spreadsheets/objects.csv", content: "object_id\nobj-002" }],
      "Remove obj-001 via Telar Compositor",
      undefined,         // messageBody — MUST be undefined or a string, never string[]
      orphanFiles,       // deletions — slot 8
    );

    const secondBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[2][1].body
    );
    const input = secondBody.variables.input;
    // Orphan image paths travel through as deletions, not as a mis-placed body
    expect(input.fileChanges.deletions).toHaveLength(3);
    expect(input.fileChanges.deletions.map((d: { path: string }) => d.path)).toEqual(orphanFiles);
    // No stray body — message is just headline
    expect(input.message.body).toBeUndefined();
    expect(input.message.headline).toBe("Remove obj-001 via Telar Compositor");
  });

  it("Test 9d: deletion paths already absent at the expected head are dropped", async () => {
    // createCommitOnBranch rejects the entire commit when a deletion targets a
    // path that is not in the tree, so a replayed migration whose deletion has
    // already landed must not be sent again.
    const dels = [".github/dependabot.yml", "_layouts/deprecated.html"];
    globalThis.fetch = makeGraphqlFetch([
      HEAD_OID_RESPONSE,
      makePathExistenceResponse(dels, [".github/dependabot.yml"]),
      COMMIT_RESPONSE,
    ]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "_config.yml", content: "telar:\n  version: 1.6.2" }],
      "Upgrade Telar from 1.5.3 to 1.6.2",
      undefined,
      dels,
    );

    const mutationBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[2][1].body
    );
    const fileChanges = mutationBody.variables.input.fileChanges;
    expect(fileChanges.deletions).toHaveLength(1);
    expect(fileChanges.deletions[0]).toEqual({ path: "_layouts/deprecated.html" });
  });

  it("Test 9e: when every deletion path is absent, fileChanges.deletions is omitted", async () => {
    const dels = [".github/dependabot.yml"];
    globalThis.fetch = makeGraphqlFetch([
      HEAD_OID_RESPONSE,
      makePathExistenceResponse(dels, dels),
      COMMIT_RESPONSE,
    ]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "_config.yml", content: "telar:\n  version: 1.6.2" }],
      "Upgrade Telar from 1.5.3 to 1.6.2",
      undefined,
      dels,
    );

    const mutationBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[2][1].body
    );
    expect(mutationBody.variables.input.fileChanges.deletions).toBeUndefined();
  });

  it("Test 9g: a 5xx on the deletion probe surfaces as GitHubTransientError", async () => {
    // The probe runs before the mutation and outside its catch, so the class
    // reaches the caller intact — which is what lets the upgrade's workflow
    // commit retry a probe failure on the same footing as a mutation failure.
    let call = 0;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      call += 1;
      if (call === 1) {
        return { ok: true, status: 200, json: async () => HEAD_OID_RESPONSE };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    });

    const err = await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "_config.yml", content: "telar:\n  version: 1.6.2" }],
      "Update Telar workflows for v1.6.2",
      undefined,
      [".github/workflows/retired.yml"],
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(GitHubTransientError);
    expect((err as GitHubTransientError).status).toBe(503);
  });

  it("Test 9f: existence probe queries each path at the expected head OID", async () => {
    const dels = [".github/dependabot.yml", "_layouts/deprecated.html"];
    globalThis.fetch = makeGraphqlFetch([
      HEAD_OID_RESPONSE,
      makePathExistenceResponse(dels),
      COMMIT_RESPONSE,
    ]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "_config.yml", content: "telar:\n  version: 1.6.2" }],
      "Upgrade Telar from 1.5.3 to 1.6.2",
      undefined,
      dels,
    );

    const probeBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body
    );
    expect(probeBody.query).toContain("CheckPaths");
    expect(probeBody.variables.p0).toBe("abc123deadbeef:.github/dependabot.yml");
    expect(probeBody.variables.p1).toBe("abc123deadbeef:_layouts/deprecated.html");
  });

  it("Test 9: supports multiple files in a single commit (2 files in additions array)", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    await commitFilesToRepo(TOKEN, OWNER, REPO, BRANCH, [
      { path: "objects.csv", content: "object_id\nobj-001" },
      { path: "_config.yml", content: "google_sheets:\n  enabled: false" },
    ], "chore: update objects and config");

    const secondBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body
    );
    const additions = secondBody.variables.input.fileChanges.additions;
    expect(additions).toHaveLength(2);
    expect(additions.map((a: { path: string }) => a.path)).toEqual([
      "objects.csv",
      "_config.yml",
    ]);
  });
});

// ---------------------------------------------------------------------------
// commitFilesToRepo skipCi tests
// ---------------------------------------------------------------------------

describe("commitFilesToRepo skipCi", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("Test skipCi-1: when skipCi=true, headline ends with ' [skip ci]'", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "objects.csv", content: "object_id\nobj-001" }],
      "chore: update objects",
      undefined,
      undefined,
      true, // skipCi
    );

    const secondBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body
    );
    const headline = secondBody.variables.input.message.headline;
    expect(headline).toBe("chore: update objects [skip ci]");
  });

  it("Test skipCi-2: when skipCi=false or omitted, headline equals raw message (no [skip ci])", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "objects.csv", content: "object_id\nobj-001" }],
      "chore: update objects",
    );

    const secondBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body
    );
    const headline = secondBody.variables.input.message.headline;
    expect(headline).toBe("chore: update objects");
    expect(headline).not.toContain("[skip ci]");
  });

  it("Test skipCi-3: when skipCi=true and messageBody provided, body is still sent separately", async () => {
    globalThis.fetch = makeGraphqlFetch([HEAD_OID_RESPONSE, COMMIT_RESPONSE]);

    await commitFilesToRepo(
      TOKEN, OWNER, REPO, BRANCH,
      [{ path: "objects.csv", content: "object_id\nobj-001" }],
      "chore: update objects",
      "This is the body text",
      undefined,
      true, // skipCi
    );

    const secondBody = JSON.parse(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body
    );
    const message = secondBody.variables.input.message;
    expect(message.headline).toBe("chore: update objects [skip ci]");
    expect(message.body).toBe("This is the body text");
  });
});

// ---------------------------------------------------------------------------
// disableGoogleSheetsInConfig tests
// ---------------------------------------------------------------------------

const CONFIG_ENABLED = `
title: My Telar Site
google_sheets:
  enabled: true
  published_url: "https://docs.google.com/spreadsheets/d/abc123"
`.trim();

const CONFIG_DISABLED = `
title: My Telar Site
google_sheets:
  enabled: false
  published_url: "https://docs.google.com/spreadsheets/d/abc123"
`.trim();

describe("disableGoogleSheetsInConfig", () => {
  it("Test 10: changes 'enabled: true' to 'enabled: false' under google_sheets", () => {
    const result = disableGoogleSheetsInConfig(CONFIG_ENABLED);
    expect(result).toContain("enabled: false");
    expect(result).not.toContain("enabled: true");
  });

  it("Test 11: preserves all other _config.yml content (comments, other keys, published_url)", () => {
    const configWithComments = `
# Site config
title: My Telar Site
google_sheets:
  # Google Sheets integration
  enabled: true
  published_url: "https://docs.google.com/spreadsheets/d/abc123"
# End config
`.trim();

    const result = disableGoogleSheetsInConfig(configWithComments);
    expect(result).toContain("# Site config");
    expect(result).toContain("title: My Telar Site");
    expect(result).toContain("# Google Sheets integration");
    expect(result).toContain('published_url: "https://docs.google.com/spreadsheets/d/abc123"');
    expect(result).toContain("# End config");
    expect(result).toContain("enabled: false");
  });

  it("Test 12: is idempotent — running on already-disabled config returns unchanged content", () => {
    const result = disableGoogleSheetsInConfig(CONFIG_DISABLED);
    expect(result).toBe(CONFIG_DISABLED);
  });

  it("Test 13: isGoogleSheetsEnabled returns true when config has google_sheets with enabled: true", () => {
    expect(isGoogleSheetsEnabled(CONFIG_ENABLED)).toBe(true);
  });

  it("Test 14: isGoogleSheetsEnabled returns false when config has enabled: false or no google_sheets block", () => {
    expect(isGoogleSheetsEnabled(CONFIG_DISABLED)).toBe(false);
    expect(isGoogleSheetsEnabled("title: My Site\nbaseurl: /my-site")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// listWorkflowRunsBySha tests
// ---------------------------------------------------------------------------

const WORKFLOW_RUNS_RESPONSE = {
  workflow_runs: [
    {
      id: 12345,
      name: "Build and Deploy Telar Site",
      status: "completed",
      conclusion: "success",
      html_url: "https://github.com/testuser/my-site/actions/runs/12345",
    },
    {
      id: 12344,
      name: "Build and Deploy Telar Site",
      status: "completed",
      conclusion: "success",
      html_url: "https://github.com/testuser/my-site/actions/runs/12344",
    },
  ],
};

describe("listWorkflowRunsBySha", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("Test 15: sends GET to correct URL with head_sha query param", async () => {
    const sha = "abc123def456";
    globalThis.fetch = makeRestFetch(WORKFLOW_RUNS_RESPONSE);

    await listWorkflowRunsBySha(TOKEN, OWNER, REPO, sha);

    const [url] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe(
      `https://api.github.com/repos/${OWNER}/${REPO}/actions/runs?head_sha=${sha}`
    );
  });

  it("Test 16: returns mapped array of { id, name, status, conclusion, html_url }", async () => {
    globalThis.fetch = makeRestFetch(WORKFLOW_RUNS_RESPONSE);

    const result = await listWorkflowRunsBySha(TOKEN, OWNER, REPO, "abc123");
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      id: 12345,
      name: "Build and Deploy Telar Site",
      status: "completed",
      conclusion: "success",
      html_url: "https://github.com/testuser/my-site/actions/runs/12345",
    });
  });

  it("Test 17: returns empty array for 0 workflow_runs", async () => {
    globalThis.fetch = makeRestFetch({ workflow_runs: [] });

    const result = await listWorkflowRunsBySha(TOKEN, OWNER, REPO, "abc123");
    expect(result).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// getJobSteps tests
// ---------------------------------------------------------------------------

const JOB_STEPS = [
  { name: "Checkout repository", status: "completed", conclusion: "success" },
  { name: "Set up Ruby", status: "completed", conclusion: "success" },
  { name: "Build JavaScript bundle", status: "in_progress", conclusion: null },
];

describe("getJobSteps", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("Test 18: sends GET to correct jobs URL and returns steps array from jobs[0].steps", async () => {
    const runId = 99999;
    globalThis.fetch = makeRestFetch({
      jobs: [{ steps: JOB_STEPS }],
    });

    const result = await getJobSteps(TOKEN, OWNER, REPO, runId);

    const [url] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe(
      `https://api.github.com/repos/${OWNER}/${REPO}/actions/runs/${runId}/jobs`
    );
    expect(result).toHaveLength(3);
    expect(result[0].name).toBe("Checkout repository");
  });
});

// ---------------------------------------------------------------------------
// mapStepsToBuildPhases tests
// ---------------------------------------------------------------------------

describe("mapStepsToBuildPhases", () => {
  it("Test 19: maps workflow step names to correct phases", () => {
    const steps = [
      { name: "Checkout repository", status: "completed", conclusion: "success" },
      { name: "Build JavaScript bundle", status: "completed", conclusion: "success" },
      { name: "Convert CSV to JSON", status: "in_progress", conclusion: null },
      { name: "Build Jekyll site", status: "queued", conclusion: null },
      { name: "Restore IIIF tiles from cache", status: "queued", conclusion: null },
      { name: "Deploy to GitHub Pages", status: "queued", conclusion: null },
    ];

    const phases = mapStepsToBuildPhases(steps);
    const phaseMap = Object.fromEntries(phases.map((p) => [p.id, p]));

    expect(phaseMap["setup"].status).toBe("completed");
    expect(phaseMap["build-js"].status).toBe("completed");
    expect(phaseMap["process-data"].status).toBe("in_progress");
    expect(phaseMap["build-site"].status).toBe("queued");
    expect(phaseMap["iiif"].status).toBe("queued");
    expect(phaseMap["deploy"].status).toBe("queued");
  });

  it("Test 20: skips the 'Fetch data from Google Sheets (if enabled)' step entirely", () => {
    const steps = [
      { name: "Checkout repository", status: "completed", conclusion: "success" },
      { name: "Fetch data from Google Sheets (if enabled)", status: "skipped", conclusion: "skipped" },
      { name: "Convert CSV to JSON", status: "completed", conclusion: "success" },
    ];

    const phases = mapStepsToBuildPhases(steps);
    // Google Sheets step should not affect any phase
    const phaseMap = Object.fromEntries(phases.map((p) => [p.id, p]));
    expect(phaseMap["process-data"].status).toBe("completed");
    expect(phaseMap["process-data"].conclusion).toBe("success");
  });

  it("Test 21: aggregates phase status: completed when all steps completed, in_progress when any step in_progress, queued otherwise", () => {
    const steps = [
      { name: "Set up Ruby", status: "completed", conclusion: "success" },
      { name: "Set up Python", status: "in_progress", conclusion: null },
      { name: "Set up Node.js", status: "queued", conclusion: null },
    ];

    const phases = mapStepsToBuildPhases(steps);
    const setup = phases.find((p) => p.id === "setup")!;
    // One step is in_progress → phase is in_progress
    expect(setup.status).toBe("in_progress");
  });

  it("Test 22: sets phase conclusion to 'failure' if any step in the phase failed", () => {
    const steps = [
      { name: "Checkout repository", status: "completed", conclusion: "success" },
      { name: "Set up Ruby", status: "completed", conclusion: "failure" },
    ];

    const phases = mapStepsToBuildPhases(steps);
    const setup = phases.find((p) => p.id === "setup")!;
    expect(setup.conclusion).toBe("failure");
  });

  it("Test 23: BUILD_PHASES array has exactly 6 entries: setup, build-js, process-data, build-site, iiif, deploy", () => {
    expect(BUILD_PHASES).toHaveLength(6);
    expect(BUILD_PHASES.map((p) => p.id)).toEqual([
      "setup",
      "build-js",
      "process-data",
      "build-site",
      "iiif",
      "deploy",
    ]);
  });
});

// ---------------------------------------------------------------------------
// verifySiteUrl tests
// ---------------------------------------------------------------------------

const CONFIG_WITH_URL = `
url: "https://testuser.github.io"
baseurl: "/my-telar-site"
title: My Site
`.trim();

const CONFIG_URL_ONLY = `
url: "https://testuser.github.io"
baseurl: ""
title: My Site
`.trim();

describe("verifySiteUrl", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns pagesEnabled: false and match: false when GitHub Pages API returns non-OK", async () => {
    globalThis.fetch = makeRestFetch({}, 404);

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);

    expect(result.pagesEnabled).toBe(false);
    expect(result.match).toBe(false);
    expect(result.pagesUrl).toBe("");
    expect(result.configUrl).toBe("https://testuser.github.io/my-telar-site");
  });

  it.each([500, 503, 408, 429])("marks a Pages read that answers %i as failed, not as Pages off", async (status) => {
    globalThis.fetch = makeRestFetch({}, status);

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);

    expect(result.readFailed).toBe(true);
  });

  it.each([401, 403])("marks a Pages read refused with %i, which has no URL to compare", async (status) => {
    globalThis.fetch = makeRestFetch({}, status);
    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);
    expect(result.readRefused).toBe(true);
    expect(result.readFailed).toBeUndefined();
  });

  it("does not mark a 404 as refused", async () => {
    globalThis.fetch = makeRestFetch({}, 404);
    expect((await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL)).readRefused).toBeUndefined();
  });

  it.each([404, 401, 403])("leaves a Pages read that answers %i as an answer", async (status) => {
    globalThis.fetch = makeRestFetch({}, status);

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);

    expect(result.readFailed).toBeUndefined();
    expect(result.pagesEnabled).toBe(false);
  });

  it("returns match: true when config url+baseurl equals the GitHub Pages html_url", async () => {
    globalThis.fetch = makeRestFetch({
      html_url: "https://testuser.github.io/my-telar-site",
      https_enforced: true,
    });

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);

    expect(result.pagesEnabled).toBe(true);
    expect(result.match).toBe(true);
    expect(result.pagesUrl).toBe("https://testuser.github.io/my-telar-site");
  });

  it("returns match: false when config url+baseurl differs from GitHub Pages html_url", async () => {
    globalThis.fetch = makeRestFetch({
      html_url: "https://testuser.github.io/different-repo",
      https_enforced: true,
    });

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);

    expect(result.pagesEnabled).toBe(true);
    expect(result.match).toBe(false);
  });

  it("normalises http:// Pages URL to https:// before comparing", async () => {
    globalThis.fetch = makeRestFetch({
      html_url: "http://testuser.github.io/my-telar-site",
      https_enforced: true,
    });

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);

    expect(result.pagesUrl).toBe("https://testuser.github.io/my-telar-site");
    expect(result.match).toBe(true);
  });

  it("strips trailing slash from the full Pages URL before comparing", async () => {
    // The implementation strips a trailing slash from the end of the Pages URL
    // and configUrl (after concatenation) but does not normalise intermediate
    // slashes from url+baseurl concatenation. This test verifies the end-of-string
    // trailing slash is stripped correctly.
    const configNoTrailingInBaseurl = `
url: "https://testuser.github.io"
baseurl: "/my-telar-site"
title: My Site
`.trim();

    globalThis.fetch = makeRestFetch({
      // Pages API returns URL with trailing slash
      html_url: "https://testuser.github.io/my-telar-site/",
      https_enforced: true,
    });

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, configNoTrailingInBaseurl);

    // Pages URL trailing slash is stripped — should match the config value
    expect(result.pagesEnabled).toBe(true);
    expect(result.pagesUrl).toBe("https://testuser.github.io/my-telar-site");
    expect(result.match).toBe(true);
  });

  it("sends request to correct GitHub Pages API endpoint with auth headers", async () => {
    globalThis.fetch = makeRestFetch({
      html_url: "https://testuser.github.io/my-telar-site",
    });

    await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);

    const [url, opts] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.github.com/repos/${OWNER}/${REPO}/pages`);
    const headers = opts.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(`Bearer ${TOKEN}`);
  });

  // --- opt-in Pages-settling backoff (#3) ----------------------------------
  // Right after Pages is enabled, GET /pages returns a transient 404 until the
  // first deployment registers. The backoff is opt-in (default off) so the
  // commit-hot-path callers in _app.objects.tsx never eat the latency.
  const restResponse = (body: unknown, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  it("with the retry opt-in, a transient settling 404 that clears → pagesEnabled:true", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(restResponse({}, 404))
      .mockResolvedValueOnce(
        restResponse({ html_url: "https://testuser.github.io/my-telar-site", https_enforced: true }),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL, {
      attempts: 3,
      intervalMs: 0,
    });

    expect(result.pagesEnabled).toBe(true);
    expect(result.match).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("with the retry opt-in, a persistent 404 → false after exactly N attempts (bounded)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(restResponse({}, 404));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL, {
      attempts: 3,
      intervalMs: 0,
    });

    expect(result.pagesEnabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("with the retry opt-in, a non-transient failure (403) breaks immediately without burning retries", async () => {
    const fetchMock = vi.fn().mockResolvedValue(restResponse({}, 403));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL, {
      attempts: 3,
      intervalMs: 0,
    });

    expect(result.pagesEnabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("by default (no opts) does NOT retry — a single 404 returns false immediately", async () => {
    const fetchMock = vi.fn().mockResolvedValue(restResponse({}, 404));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_URL);

    expect(result.pagesEnabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads url+baseurl correctly when their lines carry inline comments", async () => {
    // Before the shared scalar reader, a quoted+commented `url:` line failed the
    // anchored regex outright, so configUrl silently dropped the url segment.
    const CONFIG_WITH_COMMENTS = `
url: "https://testuser.github.io" # managed by Telar Compositor
baseurl: "/my-telar-site" # base path
title: My Site
`.trim();

    globalThis.fetch = makeRestFetch({
      html_url: "https://testuser.github.io/my-telar-site",
      https_enforced: true,
    });

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_WITH_COMMENTS);

    expect(result.configUrl).toBe("https://testuser.github.io/my-telar-site");
    expect(result.match).toBe(true);
  });

  it("reads a bare url value without folding a trailing comment into it", async () => {
    const CONFIG_BARE_COMMENTED = `
url: https://testuser.github.io # deploy target
baseurl: /my-telar-site # base path
title: My Site
`.trim();

    globalThis.fetch = makeRestFetch({
      html_url: "https://testuser.github.io/my-telar-site",
      https_enforced: true,
    });

    const result = await verifySiteUrl(TOKEN, OWNER, REPO, CONFIG_BARE_COMMENTED);

    expect(result.configUrl).toBe("https://testuser.github.io/my-telar-site");
    expect(result.match).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// dispatchWorkflow tests
// ---------------------------------------------------------------------------

describe("dispatchWorkflow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("dispatches-1: returns DispatchResult with runId=0 on 204 (legacy fallback)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 204,
      text: async () => "",
    });

    const result: DispatchResult = await dispatchWorkflow(TOKEN, OWNER, REPO, "objects-only.yml");

    expect(result).toEqual({ runId: 0, runUrl: "", htmlUrl: "" });

    const [url, opts] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/objects-only.yml/dispatches`
    );
    expect(opts.method).toBe("POST");
    const body = JSON.parse(opts.body as string);
    expect(body.ref).toBe("main");
    expect(body.return_run_details).toBe(true);
  });

  it("dispatches-2: passes inputs in request body and return_run_details: true", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 204,
      text: async () => "",
    });

    await dispatchWorkflow(TOKEN, OWNER, REPO, "iiif-only.yml", { object_ids: "obj-001,obj-002" });

    const body = JSON.parse(
      ((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit).body as string
    );
    expect(body.inputs).toEqual({ object_ids: "obj-001,obj-002" });
    expect(body.return_run_details).toBe(true);
  });

  it("dispatches-3: throws Error with status code when dispatch fails", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      text: async () => "Unprocessable Entity",
    });

    await expect(
      dispatchWorkflow(TOKEN, OWNER, REPO, "objects-only.yml")
    ).rejects.toThrow("422");
  });

  it("dispatches-4: returns DispatchResult with runId from JSON body on 200 response", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        workflow_run_id: 12345,
        run_url: "https://api.github.com/repos/testuser/my-telar-site/actions/runs/12345",
        html_url: "https://github.com/testuser/my-telar-site/actions/runs/12345",
      }),
    });

    const result: DispatchResult = await dispatchWorkflow(TOKEN, OWNER, REPO, "iiif-only.yml");

    expect(result.runId).toBe(12345);
    expect(result.runUrl).toBe("https://api.github.com/repos/testuser/my-telar-site/actions/runs/12345");
    expect(result.htmlUrl).toBe("https://github.com/testuser/my-telar-site/actions/runs/12345");
  });

  it("dispatches-5: sends correct URL with workflow file name", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        workflow_run_id: 99,
        run_url: "https://api.github.com/repos/testuser/my-telar-site/actions/runs/99",
        html_url: "https://github.com/testuser/my-telar-site/actions/runs/99",
      }),
    });

    await dispatchWorkflow(TOKEN, OWNER, REPO, "iiif-only.yml");

    const [url] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe(
      `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/iiif-only.yml/dispatches`
    );
  });
  it("dispatch-6: a 2xx whose body cannot be read is an accepted dispatch with no run", async () => {
    // The dispatch succeeded; only the response body failed. Throwing here
    // would tell the caller the build never started, and the caller would say
    // so on screen while the build ran.
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    });

    const result: DispatchResult = await dispatchWorkflow(TOKEN, OWNER, REPO, "build.yml");

    expect(result).toEqual({ runId: 0, runUrl: "", htmlUrl: "" });
  });

  it("dispatch-7: a 2xx body without run details is an accepted dispatch with no run", async () => {
    globalThis.fetch = makeRestFetch({});

    const result: DispatchResult = await dispatchWorkflow(TOKEN, OWNER, REPO, "build.yml");

    expect(result).toEqual({ runId: 0, runUrl: "", htmlUrl: "" });
  });

  // `null` and `[]` parse without error, so a parse-only guard lets them
  // through and the field read throws where nothing catches it — an accepted
  // dispatch would reach the caller as a failed one.
  it("dispatch-8: a 2xx whose body parses to null is an accepted dispatch with no run", async () => {
    globalThis.fetch = makeRestFetch(null);

    const result: DispatchResult = await dispatchWorkflow(TOKEN, OWNER, REPO, "build.yml");

    expect(result).toEqual({ runId: 0, runUrl: "", htmlUrl: "" });
  });

  it("dispatch-9: a 2xx whose body parses to an array is an accepted dispatch with no run", async () => {
    globalThis.fetch = makeRestFetch([]);

    const result: DispatchResult = await dispatchWorkflow(TOKEN, OWNER, REPO, "build.yml");

    expect(result).toEqual({ runId: 0, runUrl: "", htmlUrl: "" });
  });
});

// ---------------------------------------------------------------------------
// getLatestWorkflowRun tests
// ---------------------------------------------------------------------------

const LATEST_RUN_RESPONSE = {
  workflow_runs: [
    {
      id: 99001,
      name: "Process Objects (Compositor)",
      status: "in_progress",
      conclusion: null,
      html_url: "https://github.com/testuser/my-site/actions/runs/99001",
    },
  ],
};

describe("getLatestWorkflowRun", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("latest-run-1: returns first workflow run from response", async () => {
    globalThis.fetch = makeRestFetch(LATEST_RUN_RESPONSE);

    const result = await getLatestWorkflowRun(TOKEN, OWNER, REPO, "objects-only.yml");

    const [url] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe(
      `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/objects-only.yml/runs?per_page=1`
    );
    expect(result).not.toBeNull();
    expect(result?.id).toBe(99001);
    expect(result?.name).toBe("Process Objects (Compositor)");
  });

  it("latest-run-2: returns null when API returns non-OK status", async () => {
    globalThis.fetch = makeRestFetch({}, 404);

    const result = await getLatestWorkflowRun(TOKEN, OWNER, REPO, "objects-only.yml");

    expect(result).toBeNull();
  });

  it("latest-run-3: returns null when workflow_runs is empty", async () => {
    globalThis.fetch = makeRestFetch({ workflow_runs: [] });

    const result = await getLatestWorkflowRun(TOKEN, OWNER, REPO, "objects-only.yml");

    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// getWorkflowRun tests
// ---------------------------------------------------------------------------

const ONE_RUN_RESPONSE = {
  id: 99002,
  name: "Build and deploy Telar site",
  status: "in_progress",
  conclusion: null,
  html_url: "https://github.com/testuser/my-telar-site/actions/runs/99002",
  head_sha: "tipsha0",
};

describe("getWorkflowRun", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("one-run-1: reads the run by id and returns its head_sha and URL", async () => {
    globalThis.fetch = makeRestFetch(ONE_RUN_RESPONSE);

    const result = await getWorkflowRun(TOKEN, OWNER, REPO, 99002);

    const [url, opts] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`https://api.github.com/repos/${OWNER}/${REPO}/actions/runs/99002`);
    expect((opts.headers as Record<string, string>)["Authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(result?.head_sha).toBe("tipsha0");
    expect(result?.html_url).toBe(ONE_RUN_RESPONSE.html_url);
  });

  it("one-run-2: returns null on the 404 a just-dispatched run gives", async () => {
    globalThis.fetch = makeRestFetch({}, 404);

    expect(await getWorkflowRun(TOKEN, OWNER, REPO, 99002)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// enableGitHubPages tests
// ---------------------------------------------------------------------------

describe("enableGitHubPages", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("POSTs to /repos/{owner}/{repo}/pages with build_type: workflow", async () => {
    globalThis.fetch = makeRestFetch({
      html_url: "https://testuser.github.io/my-telar-site",
    }, 201);

    await enableGitHubPages(TOKEN, OWNER, REPO);

    const [url, opts] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.github.com/repos/${OWNER}/${REPO}/pages`);
    expect(opts.method).toBe("POST");
    const body = JSON.parse(opts.body as string);
    expect(body.build_type).toBe("workflow");
  });

  it("returns pagesUrl from the API response html_url, normalised to https", async () => {
    globalThis.fetch = makeRestFetch({
      html_url: "http://testuser.github.io/my-telar-site",
    }, 201);

    const result = await enableGitHubPages(TOKEN, OWNER, REPO);

    expect(result.pagesUrl).toBe("https://testuser.github.io/my-telar-site");
  });

  it("throws an error when the API responds with non-OK status", async () => {
    globalThis.fetch = makeRestFetch("Conflict: Pages already enabled", 409);
    // makeRestFetch uses json() but the error path uses text() — mock text too
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      text: async () => "Conflict: Pages already enabled",
    });

    await expect(enableGitHubPages(TOKEN, OWNER, REPO)).rejects.toThrow("409");
  });

  it("sends Authorization header with the provided token", async () => {
    globalThis.fetch = makeRestFetch({ html_url: "https://testuser.github.io/my-telar-site" }, 201);

    await enableGitHubPages(TOKEN, OWNER, REPO);

    const opts = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit;
    const headers = opts.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(`Bearer ${TOKEN}`);
  });

  it("throws pages_permission_denied on 403", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ message: "Resource not accessible by integration" }),
      text: async () => JSON.stringify({ message: "Resource not accessible by integration" }),
    });

    await expect(
      enableGitHubPages(TOKEN, OWNER, REPO)
    ).rejects.toThrow("pages_permission_denied");
  });

  it("throws generic error on other failures (e.g. 422)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => "Validation failed",
      text: async () => "Validation failed",
    });

    await expect(
      enableGitHubPages(TOKEN, OWNER, REPO)
    ).rejects.toThrow("Failed to enable GitHub Pages: 422");
  });
});

describe("isRepoPrivate", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("reads the repository's visibility", async () => {
    globalThis.fetch = makeRestFetch({ private: true });
    await expect(isRepoPrivate(TOKEN, OWNER, REPO)).resolves.toBe(true);

    globalThis.fetch = makeRestFetch({ private: false });
    await expect(isRepoPrivate(TOKEN, OWNER, REPO)).resolves.toBe(false);
  });

  it("asks the repository endpoint, not the Pages one", async () => {
    const fetchMock = makeRestFetch({ private: false });
    globalThis.fetch = fetchMock;

    await isRepoPrivate(TOKEN, OWNER, REPO);

    expect(fetchMock.mock.calls[0][0]).toBe(
      `https://api.github.com/repos/${OWNER}/${REPO}`,
    );
  });

  // The three states are the point, and these are the two that are easy to
  // collapse into `false`. Every caller renders "your repository is private"
  // off a `true` and says nothing otherwise, so a failed probe answering
  // `false` would be indistinguishable from a public repository — and a failed
  // probe answering `true` would accuse an author's repository on no evidence.
  it("answers null when GitHub refuses the question", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ message: "Not Found" }),
    });
    await expect(isRepoPrivate(TOKEN, OWNER, REPO)).resolves.toBeNull();
  });

  it("answers null when the request throws", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("network down"));
    await expect(isRepoPrivate(TOKEN, OWNER, REPO)).resolves.toBeNull();
  });

  it("answers null when the payload carries no visibility at all", async () => {
    globalThis.fetch = makeRestFetch({ name: REPO });
    await expect(isRepoPrivate(TOKEN, OWNER, REPO)).resolves.toBeNull();
  });
});

describe("mapStepsToBuildPhases — the workflow's own step names", () => {
  const done = (name: string, conclusion = "success") => ({ name, status: "completed", conclusion });
  const phaseOf = (steps: ReturnType<typeof done>[], id: string) =>
    mapStepsToBuildPhases(steps).find((p) => p.id === id)!;

  it("a run where 'Set up Ruby' failed concludes in failure at the setup phase only", () => {
    const phases = mapStepsToBuildPhases([
      done("Checkout repository"),
      done("Set up Ruby", "failure"),
      done("Set up Python", "skipped"),
      done("Build JavaScript bundle", "skipped"),
    ]);
    expect(phases.filter((p) => p.conclusion === "failure").map((p) => p.id)).toEqual(["setup"]);
  });

  it("a run where 'Process audio objects (peaks + clips)' failed concludes in failure at the iiif phase", () => {
    const phases = mapStepsToBuildPhases([
      done("Build Jekyll site"),
      done("Restore audio data from cache"),
      done("Process audio objects (peaks + clips)", "failure"),
      done("Generate IIIF tiles into _site", "skipped"),
    ]);
    expect(phases.filter((p) => p.conclusion === "failure").map((p) => p.id)).toEqual(["iiif"]);
  });

  it.each([
    ["Install audio processing tools (audiowaveform)", "setup"],
    ["Check for destination conflicts", "build-site"],
    ["Encrypt protected stories", "build-site"],
    ["Restore audio data from cache", "iiif"],
    ["Detect if audio regeneration is needed", "iiif"],
    ["Process audio objects (peaks + clips)", "iiif"],
    ["Copy audio data to cache directory", "iiif"],
    ["Save audio data to cache", "iiif"],
    ["Restore audio data from cache (when skipping regeneration)", "iiif"],
    ["Hash the IIIF tile inputs", "iiif"],
  ])("a failure of %s lands in %s", (name, id) => {
    expect(phaseOf([done(name, "failure")], id).conclusion).toBe("failure");
  });
});
