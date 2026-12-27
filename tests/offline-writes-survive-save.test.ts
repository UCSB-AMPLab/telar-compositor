/**
 * A change written through the collaboration object survives the next save.
 *
 * The project's Durable Object writes its own document over the same D1
 * columns at every save, so a value written to D1 alone is kept only if the
 * document has it too. The controls that used to write straight to D1 while the
 * document had not arrived now wait for it, so what remains here is the one
 * writer that has no page open over a document: the settings step of
 * onboarding, for a site that joined a course as it was created. It sends the
 * settings through the object's `/ingest-sync` route when the project has a
 * document, and writes D1 when it has none.
 *
 * Each case drives the real route action against the repository's own
 * migration chain in memory, with the COLLABORATION binding reaching a real
 * `ProjectCollaborationDO`, then saves and reads the row back. `warm` is an
 * object already holding the document; `evicted` is one that has gone, so the
 * next request or save loads the document again from the stored blob.
 *
 * The last describe holds the harness to account: a change made in the
 * document, one sent through `/ingest-sync`, one made before any document
 * exists and one made while saving is halted are all kept by the same steps.
 *
 * @version v1.5.8-beta
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as Y from "yjs";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import { ProjectCollaborationDO } from "../workers/collaboration";
import { createMemoryD1, asD1, type MemoryD1 } from "./helpers/d1-memory";
import { plantHalt } from "./helpers/halted-document";
import {
  PROJECT_ID, SECRET, buildDoc, loadProject, locate, plant, seedProject, snapshot, type DocMaps,
} from "./helpers/collaboration-fixture";
import { makeInternalMarkerHeaders } from "~/lib/internal-marker.server";
import { serializeProjectCsv } from "~/lib/publish.server";
import { action as storiesAction } from "~/routes/_app.stories";
import { action as onboardingAction } from "~/routes/onboarding";

const USER = { id: 1, github_id: 1, github_login: "u", encrypted_access_token: "e" };

type RouteAction = (args: never) => Promise<unknown>;

/** One project: its database, and whichever object instance is alive. */
class World {
  readonly memory: MemoryD1 = createMemoryD1();
  private live: ProjectCollaborationDO | null = null;
  readonly env: Record<string, unknown>;

  constructor() {
    this.env = {
      DB: asD1(this.memory),
      SESSION_SECRET: SECRET,
      // The onboarding action decrypts the caller's token before it reads the intent.
      ENCRYPTION_KEY: "0".repeat(64),
      COLLABORATION: {
        idFromName: (name: string) => name,
        get: () => ({ fetch: (request: Request) => this.object().fetch(request) }),
      },
    };
  }

  /** The live instance, or a new one that has loaded nothing yet. */
  object(): ProjectCollaborationDO {
    this.live ??= new ProjectCollaborationDO(
      {
        getWebSockets: () => [],
        blockConcurrencyWhile: async (fn: () => Promise<unknown>) => fn(),
        storage: {
          getAlarm: async () => null,
          setAlarm: async () => {},
          get: async (key: string) => (key === "docGeneration" ? 0 : undefined),
          put: async () => {},
          list: async () => new Map(),
          delete: async () => 0,
        },
        acceptWebSocket: vi.fn(),
      } as unknown as DurableObjectState,
      this.env as unknown as Env,
    );
    return this.live;
  }

  /** A loaded document, saved once, so the blob and the rows agree. */
  async open(): Promise<DocMaps> {
    const { doInstance, maps } = await loadProject(this.memory, buildDoc(true));
    this.live = doInstance;
    plant(doInstance, maps, (m) => {
      m.stories.set("private", false);
      m.stories.set("draft", false);
      m.objects.set("featured", false);
      m.steps.set("object_id", "o1");
      const config = m.stories.doc!.getMap<unknown>("config");
      config.set("title", new Y.Text("Site"));
      config.set("lang", "en");
      config.set("theme", "trama");
      config.set("url", "https://example.org");
      config.set("baseurl", "");
      const second = new Y.Map<unknown>();
      second.set("_id", null);
      second.set("story_id", "s2");
      second.set("title", new Y.Text("Second"));
      second.set("order_key", "a00002");
      second.set("private", false);
      second.set("draft", false);
      second.set("steps", new Y.Array<unknown>());
      m.stories.doc!.getArray<unknown>("stories").push([second]);
    });
    await this.save();
    return maps;
  }

  /** The instance goes; what it had saved is in the blob. */
  evict(): void {
    this.live = null;
  }

  /** A periodic save of the live instance, or the load and save of a new one. */
  async save(): Promise<void> {
    const instance = this.object();
    (instance as unknown as { projectId: number }).projectId = PROJECT_ID;
    await (instance as unknown as { ensureDocLoaded: () => Promise<void> }).ensureDocLoaded();
    await snapshot(instance);
  }

  /** The save Publish asks for before it reads D1. */
  async publishSave(): Promise<Response> {
    const headers = await makeInternalMarkerHeaders(PROJECT_ID, SECRET, "snapshot");
    return this.object().fetch(new Request("https://internal/snapshot", { method: "POST", headers }));
  }

  /** project.csv as Publish writes it from the rows D1 holds. */
  projectCsv(): string {
    const rows = this.memory.raw.prepare("SELECT * FROM stories WHERE project_id = ?").all(PROJECT_ID);
    return serializeProjectCsv(rows as never);
  }

  async post(action: unknown, fields: Record<string, string>, params: Record<string, string> = {}): Promise<unknown> {
    const request = new Request("https://compositor.test/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ siteId: String(PROJECT_ID), ...fields }).toString(),
    });
    const context = { get: () => USER, cloudflare: { env: this.env } };
    return (action as RouteAction)({ request, params, context } as never);
  }

  value(sql: string): unknown {
    const row = this.memory.raw.prepare(sql).get() as Record<string, unknown> | undefined;
    return row && Object.values(row)[0];
  }
}

let world: World;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  world = new World();
  seedProject(world.memory, "text");
  world.memory.raw.exec(
    "INSERT INTO project_members (project_id, user_id, role) VALUES (1, 1, 'convenor')",
  );
});

afterEach(() => {
  world.memory.close();
  vi.restoreAllMocks();
});

/** The settings step's fields, as the wizard sends them. */
const SETTINGS = { title: "Typed title", lang: "es", theme: "other", url: "https://typed.example.org", baseurl: "/typed" };
const READ_BACK = "SELECT title || '|' || lang || '|' || theme || '|' || url || '|' || baseurl FROM project_config WHERE project_id = 1";
const TYPED = "Typed title|es|other|https://typed.example.org|/typed";

async function saveSettings(): Promise<unknown> {
  const { encrypt } = await import("~/lib/crypto.server");
  USER.encrypted_access_token = await encrypt("t", world.env.ENCRYPTION_KEY as string);
  return world.post(onboardingAction, { intent: "save_config", project_id: "1", ...SETTINGS });
}

describe("the settings step of onboarding, for a site that has a document", () => {
  it.each(["warm", "evicted"] as const)("keeps every field through the next save with the object %s", async (state) => {
    await world.open();
    expect(world.value(READ_BACK)).toBe("Site|en|trama|https://example.org|");
    if (state === "evicted") world.evict();

    expect(await saveSettings()).toEqual({ saved: true });
    expect(world.value(READ_BACK), "after the action").toBe(TYPED);

    await world.save();
    expect(world.value(READ_BACK), "after the save").toBe(TYPED);
    const config = (world.object() as unknown as { ydoc: Y.Doc }).ydoc.getMap<unknown>("config");
    expect(String(config.get("title"))).toBe("Typed title");
    expect([config.get("lang"), config.get("theme"), config.get("url"), config.get("baseurl")]).toEqual([
      "es", "other", "https://typed.example.org", "/typed",
    ]);
  });

  it("keeps the settings in Publish's save", async () => {
    await world.open();
    await saveSettings();
    expect((await world.publishSave()).status).toBe(200);
    expect(world.value(READ_BACK)).toBe(TYPED);
  });

  it("does not say the settings were saved when the object cannot be reached", async () => {
    await world.open();
    world.env.COLLABORATION = {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => { throw new Error("unreachable"); } }),
    };
    const answer = (await saveSettings()) as { saved: boolean };

    expect(answer.saved).toBe(false);
    expect(world.value(READ_BACK)).toBe("Site|en|trama|https://example.org|");
  });

  it("does not say the settings were saved when saving is halted", async () => {
    await world.open();
    plantHalt(world.object());
    const answer = (await saveSettings()) as { saved: boolean };

    expect(answer.saved).toBe(false);
    expect(world.value(READ_BACK)).toBe("Site|en|trama|https://example.org|");
  });
});

describe("the settings step of onboarding, for a site with no document", () => {
  it("writes D1, and the document built later holds it", async () => {
    expect(await saveSettings()).toEqual({ saved: true });
    expect(world.value(READ_BACK)).toBe(TYPED);
    await world.save();
    expect(world.value(READ_BACK)).toBe(TYPED);
  });
});

describe("changes the same steps keep", () => {
  const read = "SELECT private FROM stories WHERE id = 1";
  const makePrivate = () =>
    world.post(storiesAction, { intent: "toggle-private", storyDbId: "1", currentValue: "false" });

  it("keeps a change made in the document, across an eviction and in Publish", async () => {
    const maps = await world.open();
    plant(world.object(), maps, (m) => m.stories.set("private", true));
    await world.save();
    world.evict();
    expect((await world.publishSave()).status).toBe(200);
    expect(world.value(read)).toBe(1);
    expect(world.projectCsv().split("\n").find((l) => l.includes(",s1,"))).toMatch(/,s1,.*,yes,/);
  });

  it("keeps a change sent to an evicted object through /ingest-sync", async () => {
    await world.open();
    world.evict();
    const headers = await makeInternalMarkerHeaders(PROJECT_ID, SECRET, "ingest-sync");
    const res = await world.object().fetch(new Request("https://internal/ingest-sync", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ stories: { update: [{ storyId: "s1", isPrivate: true }] } }),
    }));
    expect(res.status).toBe(200);
    await world.save();
    expect(world.value(read)).toBe(1);
    const doc = (world.object() as unknown as { ydoc: Y.Doc }).ydoc;
    expect(locate(doc).stories.get("private")).toBe(true);
  });

  it("keeps a change made before the project has a document", async () => {
    await makePrivate();
    await world.save();
    expect(world.value(read)).toBe(1);
  });

  it("keeps a change made while saving is halted", async () => {
    await world.open();
    plantHalt(world.object());
    await makePrivate();
    await snapshot(world.object());
    expect((await world.publishSave()).status).toBe(503);
    expect(world.value(read)).toBe(1);
  });
});
