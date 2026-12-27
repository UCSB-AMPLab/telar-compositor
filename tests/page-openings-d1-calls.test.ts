/**
 * Opening any page of the app on a published site asks D1 for few round trips
 * (`CAP`, and `TRIPS` where a page differs), and answers with the recorded
 * output.
 *
 * The layout loader and the page's loader run together on one context object,
 * as React Router runs them for one request. The authentication read happens
 * in middleware, outside both loaders, and costs one round trip on every
 * page; the totals below add it. The site, its role and the user's project
 * list are read once for both loaders and are not read again by any loader on
 * that context.
 *
 * Each page's output, layout and page together, is compared with the recorded
 * output in `fixtures/page-openings.json`. Set `PAGE_OUTPUTS_OUT` to a path to
 * write the recording there instead of comparing.
 *
 * @version v1.5.8-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import * as schema from "~/db/schema";
import {
  activity_log,
  glossary_terms,
  layers,
  objects,
  project_config,
  project_invites,
  project_landing,
  project_members,
  project_pages,
  projects,
  steps,
  stories,
  users,
} from "~/db/schema";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";
import { countD1, type CountedD1 } from "./helpers/d1-calls";

let sessionSite: number | undefined;
/** The version the repository's `_config.yml` names, for the pages that read it. */
let repoVersion: string | null = null;

vi.mock("~/middleware/auth.server", () => ({
  authMiddleware: vi.fn(),
  userContext: Symbol("userContext"),
}));

vi.mock("~/lib/session.server", () => ({
  createSessionStorage: vi.fn(() => ({
    getSession: vi.fn(async () => ({
      get: vi.fn((key: string) => (key === "activeProjectId" ? sessionSite : undefined)),
      set: vi.fn(),
    })),
    commitSession: vi.fn(async () => "cookie"),
  })),
}));

vi.mock("~/lib/crypto.server", () => ({ decrypt: vi.fn(async () => "token") }));

vi.mock("~/lib/github.server", () => ({
  getRepoHead: vi.fn(async () => "sha"),
  checkRepoAvailability: vi.fn(async () => ({ availability: "available" as const, canonicalFullName: null })),
  getRepoTree: vi.fn(async () => {
    if (!repoVersion) throw new Error("no repository tree in this spec");
    return { tree: [], truncated: false };
  }),
  getFileContent: vi.fn(async () => {
    if (!repoVersion) throw new Error("no repository file in this spec");
    return `version: ${repoVersion}\n`;
  }),
}));

vi.mock("~/lib/github-app.server", async (importActual) => {
  const actual = await importActual<typeof import("~/lib/github-app.server")>();
  return { ...actual, resolveProjectToken: vi.fn(async () => "token") };
});

vi.mock("~/lib/sync.server", () => ({
  computeFullSyncDiff: vi.fn(async () => ({})),
  hasDivergentChanges: vi.fn(() => false),
}));

vi.mock("~/lib/upgrade.server", async (importActual) => {
  const actual = await importActual<typeof import("~/lib/upgrade.server")>();
  return {
    ...actual,
    fetchLatestRelease: vi.fn(async () => ({ tagName: "v1.8.2", body: "" })),
    computeUpgradeDiff: vi.fn(async () => ({ additions: [], deletions: [], modifications: [] })),
  };
});

vi.mock("~/lib/import.server", async (importActual) => {
  const actual = await importActual<typeof import("~/lib/import.server")>();
  return { ...actual, scanRepoOrphanStoryIds: vi.fn(async () => []) };
});

vi.mock("~/lib/membership.server", async (importActual) => {
  const actual = await importActual<typeof import("~/lib/membership.server")>();
  return { ...actual, activeProjectOf: vi.fn(actual.activeProjectOf) };
});

import { loader as layoutLoader } from "~/routes/_app";
import { loader as storiesLoader } from "~/routes/_app.stories";
import { loader as objectsLoader } from "~/routes/_app.objects";
import { loader as editorLoader } from "~/routes/_app.stories.$storyId";
import { loader as startLoader } from "~/routes/_app.start";
import { loader as contributionsLoader } from "~/routes/_app.contributions";
import { loader as courseLoader } from "~/routes/_app.course";
import { loader as dashboardLoader } from "~/routes/_app.dashboard";
import { loader as glossaryLoader } from "~/routes/_app.glossary";
import { loader as homepageLoader } from "~/routes/_app.homepage";
import { loader as objectLoader } from "~/routes/_app.objects.$objectId";
import { loader as pagesLoader } from "~/routes/_app.pages";
import { loader as publishLoader } from "~/routes/_app.publish";
import { loader as configLoader } from "~/routes/_app.config";
import { loader as teamLoader } from "~/routes/_app.team";
import { loader as upgradeLoader } from "~/routes/_app.upgrade";
import { loader as accountLoader } from "~/routes/_app.account";
import { readLoaderSite, resolvePageProject } from "~/lib/active-project.server";
import { activeProjectOf } from "~/lib/membership.server";

const GOLDEN = join(__dirname, "fixtures", "page-openings.json");

/** The most round trips a page opening may ask of D1, with authentication. */
const CAP = 8;

/**
 * The round trips each page needs, with authentication: the site (two), then
 * the layout's batch beside the page's own, and anything the page can only
 * ask after a network answer.
 */
const TRIPS: Partial<Record<PageName, number>> = {
  contributions: 5,
  course: 5,
  dashboard: 4,
  glossary: 5,
  homepage: 5,
  object: 5,
  pages: 5,
  publish: 5,
  config: 5,
  team: 5,
  upgrade: 6,
  account: 5,
};

const PUBLISHED = "2026-12-10T00:00:00.000Z";
const NEWER = "2026-12-15T09:00:00.000Z";
const OLDER = "2026-12-01T09:00:00.000Z";
const EXPIRES = "2027-12-01T00:00:00.000Z";

let memory: MemoryD1;
let counted: CountedD1;
let db: ReturnType<typeof drizzle<typeof schema>>;

interface Seeded {
  convenor: number;
  collaborator: number;
  site: number;
  otherSite: number;
  thirdSite: number;
  storySlug: string;
}
let ids: Seeded;

async function seedUser(n: number, login: string, name: string | null) {
  const [row] = await db
    .insert(users)
    .values({
      github_id: 9000 + n,
      github_login: login,
      github_name: name,
      encrypted_access_token: "enc",
      encrypted_refresh_token: "enc",
      access_token_expires_at: EXPIRES,
      refresh_token_expires_at: EXPIRES,
      created_at: OLDER,
      updated_at: OLDER,
    })
    .returning({ id: users.id });
  return row.id;
}

async function seedSite(owner: number, repo: string, extra: Partial<typeof projects.$inferInsert> = {}) {
  const [row] = await db
    .insert(projects)
    .values({
      user_id: owner,
      github_repo_full_name: repo,
      installation_id: 1,
      github_pages_url: `https://${repo.split("/")[0]}.github.io/${repo.split("/")[1]}`,
      head_sha: "abc123",
      created_at: OLDER,
      updated_at: OLDER,
      ...extra,
    })
    .returning({ id: projects.id });
  await db.insert(project_config).values({
    project_id: row.id,
    title: `Site ${repo}`,
    theme: "trama",
    url: `https://${repo.split("/")[0]}.github.io`,
    baseurl: `/${repo.split("/")[1]}`,
    telar_version: "1.8.2",
    updated_at: OLDER,
  });
  return row.id;
}

async function seed(): Promise<Seeded> {
  const convenor = await seedUser(1, "ana", "Ana Pérez");
  const collaborator = await seedUser(2, "luis", "Luis Gómez");
  const site = await seedSite(convenor, "ana/site", { last_published_at: PUBLISHED });
  const otherSite = await seedSite(convenor, "ana/second");
  const thirdSite = await seedSite(convenor, "ana/third");

  await db.insert(project_members).values([
    { project_id: site, user_id: convenor, role: "convenor", joined_at: OLDER, welcomed_at: OLDER, presence_color: "#E47A6F", contributions: JSON.stringify({ fields_edited: 4, sessions: 2, stories_edited: ["uno"], objects_edited: [], last_active: NEWER }) },
    { project_id: site, user_id: collaborator, role: "collaborator", joined_at: OLDER, welcomed_at: OLDER, presence_color: "#6B9FE4" },
    { project_id: otherSite, user_id: convenor, role: "convenor", joined_at: OLDER, presence_color: "#E47A6F" },
    { project_id: thirdSite, user_id: convenor, role: "convenor", joined_at: OLDER, presence_color: "#E47A6F" },
  ]);
  await db.insert(project_invites).values({
    project_id: site,
    token: "6f1c2d0e-3b4a-4c5d-8e9f-0a1b2c3d4e5f",
    created_by: convenor,
    conferred_role: "collaborator",
    expires_at: EXPIRES,
  });

  const slugs = ["uno", "dos", "tres"];
  for (const [i, slug] of slugs.entries()) {
    const [story] = await db
      .insert(stories)
      .values({
        project_id: site,
        story_id: slug,
        title: `Story ${slug}`,
        order: i + 1,
        order_key: `a${i}`,
        draft: i === 2,
        updated_at: i === 0 ? NEWER : OLDER,
      })
      .returning({ id: stories.id });
    for (let n = 0; n <= 3; n++) {
      const [step] = await db
        .insert(steps)
        .values({
          story_id: story.id,
          step_number: n,
          order_key: `a${n}`,
          object_id: n === 0 ? null : `obj-${n}`,
          question: `Question ${slug} ${n}`,
          answer: `Answer ${slug} ${n}`,
          updated_at: OLDER,
        })
        .returning({ id: steps.id });
      if (n > 0) {
        await db.insert(layers).values([
          { step_id: step.id, layer_number: 1, order_key: "a0", title: "Layer one", content: "text", updated_at: OLDER },
          { step_id: step.id, layer_number: 2, order_key: "a1", title: "Layer two", content: "more", updated_at: OLDER },
        ]);
      }
    }
  }

  for (const n of [1, 2, 3, 4]) {
    await db.insert(objects).values({
      project_id: site,
      object_id: `obj-${n}`,
      title: `Object ${5 - n}`,
      order_key: `a${n}`,
      thumbnail: `/img/${n}.jpg`,
      updated_at: n === 1 ? NEWER : OLDER,
    });
  }
  await db.insert(glossary_terms).values([
    { project_id: site, term_id: "tejido", title: "Tejido", definition: "Woven", order_key: "a0", updated_at: NEWER },
    { project_id: site, term_id: "hilo", title: "Hilo", definition: "Thread", order_key: "a1", updated_at: OLDER },
  ]);
  await db.insert(project_pages).values([
    { project_id: site, title: "About", slug: "about", body: "An authored about page", order: 1, order_key: "a0", created_at: OLDER, updated_at: NEWER },
    { project_id: site, title: "Credits", slug: "credits", body: "Credits", order: 2, order_key: "a1", created_at: OLDER, updated_at: OLDER },
  ]);
  await db.insert(project_landing).values({ project_id: site, stories_heading: "Stories", updated_at: OLDER });
  await db
    .update(project_config)
    .set({ updated_at: NEWER })
    .where(eq(project_config.project_id, site));
  await db.insert(activity_log).values([
    { project_id: site, actor_user_id: convenor, verb: "edited", entity_type: "story", entity_id: "uno", entity_label: "Story uno", created_at: NEWER },
    { project_id: site, actor_user_id: collaborator, verb: "added", entity_type: "object", entity_id: "obj-1", entity_label: "Object 4", created_at: OLDER },
  ]);

  return { convenor, collaborator, site, otherSite, thirdSite, storySlug: "uno" };
}

type PageName =
  | "stories" | "objects" | "editor" | "start"
  | "contributions" | "course" | "dashboard" | "glossary" | "homepage" | "object"
  | "pages" | "publish" | "config" | "team" | "upgrade" | "account";

const PATHS: Record<PageName, () => string> = {
  stories: () => "/stories",
  objects: () => "/objects",
  editor: () => `/stories/${ids.storySlug}`,
  start: () => "/start",
  contributions: () => "/contributions",
  course: () => "/course",
  dashboard: () => "/dashboard",
  glossary: () => "/glossary",
  homepage: () => "/pages/index",
  object: () => "/objects/obj-1",
  pages: () => "/pages",
  publish: () => "/publish",
  config: () => "/config",
  team: () => "/team",
  upgrade: () => "/upgrade",
  account: () => "/account",
};

const PAGE_LOADERS = {
  stories: storiesLoader,
  objects: objectsLoader,
  editor: editorLoader,
  start: startLoader,
  contributions: contributionsLoader,
  course: courseLoader,
  dashboard: dashboardLoader,
  glossary: glossaryLoader,
  homepage: homepageLoader,
  object: objectLoader,
  pages: pagesLoader,
  publish: publishLoader,
  config: configLoader,
  team: teamLoader,
  upgrade: upgradeLoader,
  account: accountLoader,
} as const;

/** What the collaboration object is asked for, in order, with the round trips made before each. */
let doCalls: Array<{ path: string; tripsBefore: number }>;
/** Runs when the collaboration object is asked to write its document to D1. */
let onSnapshot: (() => Promise<void>) | null;

function makeContext(userId: number, courseAccess = false) {
  const collaboration = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        doCalls.push({ path, tripsBefore: counted.trips });
        if (path === "/snapshot") {
          await onSnapshot?.();
          return new Response("ok");
        }
        return new Response(JSON.stringify({ times: [] }));
      },
    }),
  };
  const env = {
    DB: counted.db,
    SESSION_SECRET: "secret",
    ENCRYPTION_KEY: "key",
    ENVIRONMENT: "test",
    COLLABORATION: collaboration,
  };
  const user = { id: userId, github_id: 0, github_login: "x", github_name: "X", github_email: null, encrypted_access_token: "enc", last_seen_release: null, course_access: courseAccess };
  return { get: () => user, cloudflare: { env } };
}

function makeRequest(page: PageName, headers: Record<string, string> = {}) {
  return new Request(`https://compositor.telar.org${PATHS[page]()}`, { headers });
}

/** A loader's answer with the promises it holds awaited, as JSON-ready data. */
async function settle(value: unknown): Promise<unknown> {
  const resolved = await value;
  if (resolved instanceof Response) return { status: resolved.status, location: resolved.headers.get("Location") };
  if (resolved === null || typeof resolved !== "object" || Array.isArray(resolved)) return resolved;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(resolved)) {
    out[key] = entry instanceof Promise ? await entry : entry;
  }
  return out;
}

/** Runs one page's layout and page loaders together on `context`, as one request. */
async function openOn(context: ReturnType<typeof makeContext>, page: PageName, request = makeRequest(page)) {
  const params = page === "editor" ? { storyId: ids.storySlug } : page === "object" ? { objectId: "obj-1" } : {};
  const answer = async (loader: unknown) => {
    try {
      return await settle((loader as (a: unknown) => unknown)({ request, context, params }));
    } catch (thrown) {
      if (thrown instanceof Response) return await settle(thrown);
      throw thrown;
    }
  };
  const [layout, body] = await Promise.all([answer(layoutLoader), answer(PAGE_LOADERS[page])]);
  // Reads the page starts and does not wait for finish after it answers.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { layout, page: body };
}

/** The state a page's opening needs beyond the seed. */
const PREPARE: Partial<Record<PageName, () => Promise<void>>> = {
  // The caller runs a course: a site of theirs made a course, with a
  // teaching assistant, two child sites of a student, and a code.
  course: async () => {
    const student = await seedUser(3, "marta", "Marta Rojas");
    await db.update(projects).set({ kind: "course" }).where(eq(projects.id, ids.otherSite));
    await db.update(projects).set({ parent_project_id: ids.otherSite }).where(eq(projects.id, ids.thirdSite));
    await db.insert(project_members).values([
      { project_id: ids.otherSite, user_id: ids.collaborator, role: "instructor", joined_at: OLDER, welcomed_at: OLDER, presence_color: "#6B9FE4" },
      { project_id: ids.thirdSite, user_id: student, role: "collaborator", joined_at: OLDER, welcomed_at: OLDER, presence_color: "#6B9FE4" },
    ]);
    // A second child, held by the same student, which sorts after the first.
    const fourth = await seedSite(student, "marta/fourth", { parent_project_id: ids.otherSite });
    await db.insert(project_members).values({ project_id: fourth, user_id: student, role: "convenor", joined_at: OLDER, welcomed_at: OLDER, presence_color: "#6B9FE4" });
    await db.insert(project_invites).values({
      project_id: ids.otherSite,
      token: "CLASS-2026",
      label: "Fall group",
      created_by: ids.convenor,
      conferred_role: "collaborator",
      expires_at: EXPIRES,
    });
    sessionSite = ids.otherSite;
  },
  // The page reports the time it was built.
  account: async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:00:00.000Z"));
  },
  // D1 holds an older version than the repository's, which the page corrects.
  upgrade: async () => {
    await db.update(project_config).set({ telar_version: "1.8.0" }).where(eq(project_config.project_id, ids.site));
    repoVersion = "1.8.2";
  },
};

async function open(page: PageName, userId = ids.convenor, headers: Record<string, string> = {}) {
  await PREPARE[page]?.();
  counted.reset();
  const answers = await openOn(makeContext(userId, page === "course"), page, makeRequest(page, headers));
  // The middleware reads the user once, ahead of both loaders.
  return { ...answers, trips: counted.trips + 1, statements: counted.statements + 1, calls: [...counted.calls] };
}

beforeEach(async () => {
  memory = createMemoryD1();
  counted = countD1(asD1(memory));
  db = drizzle(asD1(memory), { schema });
  ids = await seed();
  sessionSite = ids.site;
  doCalls = [];
  onSnapshot = null;
  repoVersion = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  memory.close();
});

const PAGES: PageName[] = [
  "stories", "objects", "editor", "start",
  "contributions", "course", "dashboard", "glossary", "homepage", "object",
  "pages", "publish", "config", "team", "upgrade", "account",
];

describe("page openings on a published site", () => {
  const recorded: Record<string, unknown> = {};

  for (const page of PAGES) {
    it(`${page}: at most ${TRIPS[page] ?? CAP} round trips, and the recorded answer`, async () => {
      const result = await open(page);
      recorded[page] = { layout: result.layout, page: result.page };

      if (process.env.PAGE_OUTPUTS_OUT) {
        const path = process.env.PAGE_OUTPUTS_OUT;
        let all: Record<string, unknown> = {};
        try { all = JSON.parse(readFileSync(path, "utf8")); } catch { /* first page */ }
        all[page] = recorded[page];
        writeFileSync(path, JSON.stringify(all, null, 2));
        const tripsPath = `${path}.trips`;
        let counts: Record<string, unknown> = {};
        try { counts = JSON.parse(readFileSync(tripsPath, "utf8")); } catch { /* first page */ }
        counts[page] = { trips: result.trips, statements: result.statements, calls: result.calls.map((c) => c.statements.length) };
        writeFileSync(tripsPath, JSON.stringify(counts, null, 2));
        return;
      }
      expect(result.trips).toBeLessThanOrEqual(TRIPS[page] ?? CAP);
      const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
      expect(JSON.parse(JSON.stringify(recorded[page]))).toEqual(golden[page]);
    });
  }
});

/** The statements of the round trips since the last reset that match `pattern`. */
function statementsMatching(pattern: RegExp): string[] {
  return counted.calls.flatMap((call) => call.statements).filter((sql) => pattern.test(sql));
}

/** The read of the caller's memberships joined to their projects. */
const MEMBERSHIP_READ = /from "project_members" inner join "projects"/;

describe("one read of the caller's sites for the loaders of a request", () => {
  it("is made once for the layout and the page that load together", async () => {
    await open("stories");
    expect(statementsMatching(MEMBERSHIP_READ)).toHaveLength(1);
    expect(statementsMatching(/^select .* from "projects" where "projects"\."id" = \? limit \?$/)).toHaveLength(1);
  });

  it("is not shared between two requests", async () => {
    counted.reset();
    await openOn(makeContext(ids.convenor), "stories");
    await db.update(projects).set({ github_repo_full_name: "ana/renamed" }).where(eq(projects.id, ids.site));
    const second = await openOn(makeContext(ids.convenor), "stories");
    expect(statementsMatching(MEMBERSHIP_READ)).toHaveLength(2);
    expect((second.page as { project: { github_repo_full_name: string } }).project.github_repo_full_name).toBe("ana/renamed");
    expect((second.layout as { repoFullName: string }).repoFullName).toBe("ana/renamed");
  });

  it("gives every loader of a request the same failure, from one attempt", async () => {
    memory.raw.exec("DROP TABLE project_members");
    counted.reset();
    const context = makeContext(ids.convenor);
    const request = makeRequest("stories");
    const first = readLoaderSite(context, request, context.cloudflare.env as unknown as Env, ids.convenor);
    const second = readLoaderSite(context, request, context.cloudflare.env as unknown as Env, ids.convenor);
    expect(second).toBe(first);
    const [a, b] = await Promise.allSettled([first, second]);
    expect(a.status).toBe("rejected");
    expect(b.status).toBe("rejected");
    expect((a as PromiseRejectedResult).reason).toBe((b as PromiseRejectedResult).reason);
    expect(statementsMatching(MEMBERSHIP_READ)).toHaveLength(1);
  });

  it("is not filled or read by an action: loaders after it on the same context read what it wrote", async () => {
    const context = makeContext(ids.convenor);
    const env = context.cloudflare.env as unknown as Env;
    // What an action does to find its site (`gatePageSite` calls it).
    const form = new FormData();
    form.set("siteId", String(ids.site));
    const request = makeRequest("stories");
    const before = await resolvePageProject(request, env, ids.convenor, form);
    expect(before.kind).toBe("ok");
    // The action's write.
    await db.update(projects).set({ github_repo_full_name: "ana/after-action" }).where(eq(projects.id, ids.site));

    const { layout, page } = await openOn(context, "stories", request);
    expect((page as { project: { github_repo_full_name: string } }).project.github_repo_full_name).toBe("ana/after-action");
    expect((layout as { repoFullName: string }).repoFullName).toBe("ana/after-action");
  });
});

describe("which site a loader opens", () => {
  it("falls back to the caller's first site when the tab names one they have left", async () => {
    await db.delete(project_members).where(eq(project_members.project_id, ids.thirdSite));
    const { layout, page } = await openOn(
      makeContext(ids.convenor),
      "stories",
      makeRequest("stories", { "X-Telar-Site": String(ids.thirdSite) }),
    );
    expect((layout as { activeProjectId: number }).activeProjectId).toBe(ids.site);
    expect((page as { project: { id: number } }).project.id).toBe(ids.site);
  });

  it("opens a child site the caller only instructs, which no list names", async () => {
    const [child] = await db
      .insert(projects)
      .values({
        user_id: ids.convenor,
        github_repo_full_name: "ana/child",
        installation_id: 1,
        parent_project_id: ids.site,
        created_at: OLDER,
        updated_at: OLDER,
      })
      .returning({ id: projects.id });
    await db.insert(project_members).values([
      { project_id: child.id, user_id: ids.convenor, role: "convenor", joined_at: OLDER, welcomed_at: OLDER, presence_color: "#E47A6F" },
      { project_id: child.id, user_id: ids.collaborator, role: "instructor", joined_at: OLDER, welcomed_at: OLDER, presence_color: "#6B9FE4" },
    ]);
    await db.insert(project_config).values({ project_id: child.id, title: "Child", telar_version: "1.8.2", updated_at: OLDER });
    const { layout, page } = await openOn(
      makeContext(ids.collaborator),
      "stories",
      makeRequest("stories", { "X-Telar-Site": String(child.id) }),
    );
    const shell = layout as { activeProjectId: number; userRole: string; allProjects: Array<{ id: number }> };
    expect(shell.activeProjectId).toBe(child.id);
    expect(shell.userRole).toBe("instructor");
    expect(shell.allProjects.map((p) => p.id)).not.toContain(child.id);
    expect((page as { project: { id: number } }).project.id).toBe(child.id);
  });
});

describe("the layout's role check", () => {
  for (const path of ["/publish", "/upgrade"]) {
    it(`redirects a caller whose role cannot use ${path}, though a later read of the layout fails`, async () => {
      vi.mocked(activeProjectOf).mockImplementationOnce(async (...args) => {
        const resolved = await (await vi.importActual<typeof import("~/lib/membership.server")>("~/lib/membership.server")).activeProjectOf(...args);
        return resolved && { ...resolved, userRole: null as never };
      });
      memory.raw.exec("DROP TABLE glossary_terms");
      const context = makeContext(ids.convenor);
      const request = new Request(`https://compositor.telar.org${path}`);
      let thrown: unknown;
      try {
        await layoutLoader({ request, context, params: {} } as never);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Response);
      expect((thrown as Response).headers.get("Location")).toBe(`/objects?denied=${path.slice(1)}`);
    });
  }

  it("sends a collaborator who must wait for the convenor from /publish to /objects", async () => {
    await db.update(projects).set({ gh_workflows_write_missing: 1 }).where(eq(projects.id, ids.site));
    await db.update(project_config).set({ telar_version: "0.5.0" }).where(eq(project_config.project_id, ids.site));
    const context = makeContext(ids.collaborator);
    const request = new Request("https://compositor.telar.org/publish");
    let thrown: unknown;
    try {
      await layoutLoader({ request, context, params: {} } as never);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).headers.get("Location")).toBe("/objects");
  });
});

describe("the pages beyond the first four", () => {
  it("reads nothing of the site for Publish until the collaboration object has written its document", async () => {
    // What the object does: D1 changes under the snapshot.
    onSnapshot = async () => {
      await db.update(stories).set({ title: "Retitled by the snapshot" }).where(eq(stories.story_id, "uno"));
    };
    const { page } = await open("publish");
    const afterSnapshot = doCalls.find((c) => c.path === "/snapshot")!.tripsBefore;
    // The layout counts what changed since the last publish beside the page.
    const contentRead = /^select (?!count\().* from "(stories|objects|project_pages|glossary_terms|steps|layers)"/;
    const before = counted.calls.slice(0, afterSnapshot).flatMap((c) => c.statements).filter((sql) => contentRead.test(sql));
    expect(before).toEqual([]);
    expect(JSON.stringify((page as { changeSummary: unknown }).changeSummary)).toContain("Retitled by the snapshot");
  });

  it("follows the repository's version in D1 when the Upgrade page opens, after reading its own", async () => {
    const { calls } = await open("upgrade");
    const statements = calls.flatMap((c) => c.statements);
    const read = statements.findIndex((sql) => /^select "id", "project_id", "title".* from "project_config"/.test(sql));
    const heal = statements.findIndex((sql) => /^update "project_config" set "telar_version"/.test(sql));
    expect(read).toBeGreaterThanOrEqual(0);
    expect(heal).toBeGreaterThan(read);
    const [row] = await db.select({ v: project_config.telar_version }).from(project_config).where(eq(project_config.project_id, ids.site));
    expect(row.v).toBe("1.8.2");
  });

  it("gives a teaching assistant the course without its staff list, and reads none", async () => {
    await PREPARE.course!();
    counted.reset();
    const { page } = await openOn(makeContext(ids.collaborator, true), "course");
    const answer = page as { role: string; staff: unknown; codes: Array<{ role: string }> };
    expect(answer.role).toBe("instructor");
    expect(answer.staff).toBeNull();
    expect(statementsMatching(/"role" IN \(/)).toEqual([]);
  });

  it("refuses a caller with no standing on the course, before reading the course", async () => {
    await PREPARE.course!();
    const student = (await db.select({ id: users.id }).from(users).where(eq(users.github_login, "marta")))[0].id;
    sessionSite = ids.thirdSite;
    counted.reset();
    const { page } = await openOn(makeContext(student, true), "course");
    expect(page).toEqual({ status: 403, location: null });
    expect(statementsMatching(/from "project_invites"/)).toEqual([]);
  });

  it("tells a collaborator they are not the convenor on the Team page", async () => {
    const { page } = await openOn(makeContext(ids.collaborator), "team");
    expect((page as { viewer: { convenor: boolean } }).viewer).toEqual({ userId: ids.collaborator, convenor: false });
  });

  it("names the course on Settings from its title, else its repository", async () => {
    await db.update(projects).set({ kind: "course" }).where(eq(projects.id, ids.otherSite));
    await db.update(projects).set({ parent_project_id: ids.otherSite }).where(eq(projects.id, ids.thirdSite));
    sessionSite = ids.thirdSite;
    const titled = await openOn(makeContext(ids.convenor), "config");
    expect((titled.page as { course: unknown }).course).toEqual({ courseName: "Site ana/second" });
    await db.update(project_config).set({ title: "   " }).where(eq(project_config.project_id, ids.otherSite));
    const untitled = await openOn(makeContext(ids.convenor), "config");
    expect((untitled.page as { course: unknown }).course).toEqual({ courseName: "ana/second" });
  });

  it("names each course on Account without a round trip for each", async () => {
    await db.update(projects).set({ parent_project_id: ids.otherSite }).where(eq(projects.id, ids.thirdSite));
    const fourth = await seedSite(ids.convenor, "ana/fourth", { parent_project_id: ids.site });
    await db.insert(project_members).values({ project_id: fourth, user_id: ids.convenor, role: "convenor", joined_at: OLDER });
    const { page, trips } = await open("account");
    const named = (page as { projects: Array<{ id: number; courseName: string | null }> }).projects;
    expect(named.find((p) => p.id === ids.thirdSite)?.courseName).toBe("Site ana/second");
    expect(named.find((p) => p.id === fourth)?.courseName).toBe("Site ana/site");
    expect(trips).toBe(TRIPS.account);
  });

  it("opens Start and Account for somebody with a membership on more than 100 sites", async () => {
    for (let i = 0; i < 101; i++) {
      const id = await seedSite(ids.convenor, `ana/class-${i}`);
      await db.insert(project_members).values({ project_id: id, user_id: ids.convenor, role: "convenor", joined_at: OLDER });
    }
    const start = await open("start");
    expect((start.page as { otherProjects: unknown[] }).otherProjects.length).toBeGreaterThan(100);
    const account = await open("account");
    expect((account.page as { projects: unknown[] }).projects.length).toBeGreaterThan(100);
    expect((account.layout as { sidebarMembers: unknown[] }).sidebarMembers).toHaveLength(2);
  });
});
