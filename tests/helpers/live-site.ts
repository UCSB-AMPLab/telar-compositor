/**
 * A project open in the collaboration object, over the repository's own
 * migrations and a storage that keeps what is put in it.
 *
 * Edits arrive as an editor sends them, as a sync message on an authenticated
 * socket, so each is logged, attributed and credited, and moves the document's
 * sequence. `evict` drops the instance and opens another on the same rows and
 * the same storage, which is what a save usually runs in: the platform
 * discards the object between events.
 *
 * The importing spec mocks `cloudflare:workers`.
 *
 * @version v1.6.0-beta
 */

import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import { ProjectCollaborationDO } from "../../workers/collaboration";
import { asD1, createMemoryD1, type MemoryD1 } from "./d1-memory";
import { countD1, type CountedD1 } from "./d1-calls";

export const SITE_ID = 1;
export const COURSE_ID = 2;
export const ANA = 1;
export const LUZ = 2;

/** Every table a save may write, with what orders its rows. */
export const SAVED_TABLES = [
  "projects", "project_config", "project_landing", "stories", "steps", "layers", "objects",
  "glossary_terms", "project_pages", "project_members", "member_editing_time",
  "entity_contributors", "activity_log", "story_previous_ids", "yjs_write_guard",
] as const;

export interface SiteSize {
  stories: number;
  steps: number;
  layers: number;
  objects: number;
  terms: number;
  pages: number;
  /** Characters of prose in each long field. */
  prose: number;
}

export const SMALL_SITE: SiteSize = { stories: 3, steps: 4, layers: 2, objects: 8, terms: 5, pages: 3, prose: 40 };

/** The storage calls the object makes, over a sorted map. */
class KeptStorage {
  readonly held = new Map<string, unknown>();
  alarmAt: number | null = null;
  async get(key: string | string[]) {
    if (typeof key === "string") return this.held.get(key);
    return new Map(key.filter((k) => this.held.has(k)).map((k) => [k, this.held.get(k)]));
  }
  async put(key: string | Record<string, unknown>, value?: unknown) {
    if (typeof key === "string") this.held.set(key, value);
    else for (const [k, v] of Object.entries(key)) this.held.set(k, v);
  }
  async delete(key: string | string[]) {
    const keys = typeof key === "string" ? [key] : key;
    const removed = keys.filter((k) => this.held.delete(k)).length;
    return typeof key === "string" ? removed > 0 : removed;
  }
  async list(options: { prefix?: string; startAfter?: string; end?: string; limit?: number; reverse?: boolean } = {}) {
    const { prefix = "", startAfter, end, limit = Infinity, reverse } = options;
    const keys = [...this.held.keys()].sort().filter((k) =>
      k.startsWith(prefix) && (startAfter === undefined || k > startAfter) && (end === undefined || k < end));
    if (reverse) keys.reverse();
    return new Map(keys.slice(0, limit).map((k) => [k, this.held.get(k)]));
  }
  async transaction<T>(fn: (txn: KeptStorage) => Promise<T>) { return fn(this); }
  async getAlarm() { return this.alarmAt; }
  async setAlarm(at: number) { this.alarmAt = at; }
}

/** An open socket admitted for `userId`, which records what it is sent. */
function openSocket(userId: number) {
  let attachment: unknown = {
    userId, projectId: SITE_ID, role: "convenor", generation: 0, membershipCheckedAt: Date.now(),
  };
  return {
    readyState: 1,
    sent: [] as Uint8Array[],
    send(data: Uint8Array) { this.sent.push(data); },
    close() { this.readyState = 3; },
    deserializeAttachment: () => attachment,
    serializeAttachment: (next: unknown) => { attachment = next; },
  };
}

interface Internals {
  ydoc: Y.Doc;
  docLoaded: boolean;
  docSeq: number;
  newSessions: Set<number>;
  editsByPath: Map<string, unknown>;
  snapshotInsertFailures: Array<{ table: string; key: string; kind: string }>;
}

export interface LiveSite {
  memory: MemoryD1;
  d1: CountedD1;
  storage: KeptStorage;
  /** The socket every edit of a user arrives on. */
  socketOf(userId: number): ReturnType<typeof openSocket>;
  internals(): Internals;
  instance(): ProjectCollaborationDO;
  doc(): Y.Doc;
  edit(userId: number, change: (doc: Y.Doc) => void): Promise<void>;
  /** Change the document with no author, as the object's own repairs do. */
  plant(change: (doc: Y.Doc) => void): void;
  /** The periodic save. */
  save(): Promise<void>;
  /** Everything the object left running with `waitUntil`. */
  settled(): Promise<void>;
  evict(): Promise<void>;
  dump(): Record<string, Array<Record<string, unknown>>>;
}

const prose = (label: string, length: number) => `${label} `.repeat(Math.ceil(length / (label.length + 1))).slice(0, length);
const orderKey = (n: number) => `a${String(n).padStart(4, "0")}1`;

/** Two members, a course, and a site of `size` in rows as an import leaves them. */
export function seedSite(memory: MemoryD1, size: SiteSize): void {
  const run = (sql: string, ...values: Array<string | number | null>) => { memory.raw.prepare(sql).run(...values); };
  for (const [id, login] of [[ANA, "ana"], [LUZ, "luz"]] as const) {
    run("INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at) VALUES (?, ?, ?, 'e', 'e', '2099-01-01', '2099-01-01')", id, id, login);
  }
  run("INSERT INTO projects (id, user_id, github_repo_full_name, installation_id, kind, updated_at) VALUES (?, 1, 'o/course', 1, 'course', '2026-01-01')", COURSE_ID);
  run("INSERT INTO projects (id, user_id, github_repo_full_name, installation_id, parent_project_id, last_published_at, updated_at) VALUES (?, 1, 'o/site', 1, ?, '2026-02-01T00:00:00.000Z', '2026-01-01')", SITE_ID, COURSE_ID);
  run("INSERT INTO project_config (project_id, title, description, telar_version, glossary_kinds_json, updated_at) VALUES (?, 'Site', 'About', '1.8.2', '[]', '2026-01-01')", SITE_ID);
  run("INSERT INTO project_landing (project_id, stories_heading, welcome_body, updated_at) VALUES (?, 'Stories', 'Welcome', '2026-01-01')", SITE_ID);
  for (const user of [ANA, LUZ]) {
    run("INSERT INTO project_members (project_id, user_id, role, contributions) VALUES (?, ?, 'convenor', ?)", SITE_ID, user,
      JSON.stringify({ stories_edited: [], objects_edited: [], fields_edited: 2, sessions: 1, last_active: "2026-01-01T00:00:00.000Z" }));
    run("INSERT INTO member_editing_time (project_id, user_id, editing_seconds, writing_seconds, last_change_at, last_write_at) VALUES (?, ?, 60, 60, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')", SITE_ID, user);
  }
  let step = 0;
  let layer = 0;
  for (let s = 1; s <= size.stories; s++) {
    run('INSERT INTO stories (id, project_id, story_id, title, "order", order_key, source_path, extra_columns, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
      s, SITE_ID, `story-${s}`, `Story ${s}`, s - 1, orderKey(s), `telar-content/spreadsheets/story-${s}.csv`, '{"note":"kept"}', "2026-01-01");
    for (let t = 1; t <= size.steps; t++) {
      step += 1;
      run("INSERT INTO steps (id, story_id, step_number, order_key, kind, object_id, x, y, zoom, question, answer, extra_columns, created_by, updated_at) VALUES (?, ?, ?, ?, 'media', ?, 0.5, 0.25, 1, ?, ?, ?, 1, '2026-01-01')",
        step, s, t, orderKey(t), `object-${((step - 1) % size.objects) + 1}`, `Question ${step}`, prose(`answer${step}`, size.prose), t === 1 ? '{"plate":"IV"}' : null);
      for (let l = 1; l <= size.layers; l++) {
        layer += 1;
        run("INSERT INTO layers (id, step_id, layer_number, order_key, title, button_label, content, created_by, updated_at) VALUES (?, ?, ?, ?, ?, 'More', ?, 1, '2026-01-01')",
          layer, step, l, orderKey(l), `Layer ${layer}`, prose(`content${layer}`, size.prose));
      }
    }
  }
  for (let o = 1; o <= size.objects; o++) {
    run("INSERT INTO objects (id, project_id, object_id, title, description, source_url, order_key, origin, course_project_id, extra_columns, missing_from_repo, created_by_actor, updated_at) VALUES (?, ?, ?, ?, ?, 'https://example.org/i', ?, 'repo', ?, ?, 0, 'system', '2026-01-01')",
      o, SITE_ID, `object-${o}`, `Object ${o}`, prose(`description${o}`, size.prose), orderKey(o), o === 1 ? COURSE_ID : null, o === 2 ? '{"shelfmark":"MS 4"}' : null);
  }
  for (let g = 1; g <= size.terms; g++) {
    run("INSERT INTO glossary_terms (id, project_id, term_id, title, definition, kind, related_terms, extra_columns, order_key, updated_at) VALUES (?, ?, ?, ?, ?, NULL, 'term-1', '{\"source\":\"x\"}', ?, '2026-01-01')",
      g, SITE_ID, `term-${g}`, `Term ${g}`, prose(`definition${g}`, size.prose), orderKey(g));
  }
  for (let p = 1; p <= size.pages; p++) {
    run('INSERT INTO project_pages (id, project_id, title, slug, body, frontmatter, frontmatter_source, "order", order_key, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)',
      p, SITE_ID, `Page ${p}`, `page-${p}`, prose(`body${p}`, size.prose), `page-${p}`, p - 1, orderKey(p), "2026-01-01");
  }
}

/** Open the site, with `sockets` connected, and load its document. */
export async function openSite(
  size: SiteSize = SMALL_SITE,
  options: { wrap?: (d1: D1Database) => D1Database; seed?: (memory: MemoryD1) => void } = {},
): Promise<LiveSite> {
  const memory = createMemoryD1();
  seedSite(memory, size);
  options.seed?.(memory);
  const d1 = countD1((options.wrap ?? ((db) => db))(asD1(memory)));
  const storage = new KeptStorage();
  const sockets = new Map([ANA, LUZ].map((id) => [id, openSocket(id)]));
  let gate: Promise<unknown> = Promise.resolve();
  const background: Promise<unknown>[] = [];
  const ctx = {
    id: { toString: () => "site" },
    getWebSockets: () => [...sockets.values()],
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
      const run = gate.then(fn);
      gate = run.catch(() => undefined);
      return run;
    },
    waitUntil: (work: Promise<unknown>) => { background.push(work); },
    storage,
  };
  let live: ProjectCollaborationDO;
  const open = async () => {
    live = new ProjectCollaborationDO(ctx as unknown as DurableObjectState,
      { DB: d1.db, SESSION_SECRET: "test-session-secret", COLLABORATION: {} } as unknown as Env);
    await gate;
    if (!internals().docLoaded) throw new Error("the site did not open");
  };
  const internals = () => live as unknown as Internals;
  await open();

  return {
    memory, d1, storage, internals,
    socketOf: (userId) => sockets.get(userId)!,
    instance: () => live,
    doc: () => internals().ydoc,
    async edit(userId, change) {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(internals().ydoc));
      const before = Y.encodeStateVector(client);
      client.transact(() => change(client));
      const message = encoding.createEncoder();
      encoding.writeVarUint(message, 0);
      encoding.writeVarUint(message, 2);
      encoding.writeVarUint8Array(message, Y.encodeStateAsUpdate(client, before));
      const bytes = encoding.toUint8Array(message);
      await live.webSocketMessage(sockets.get(userId) as unknown as WebSocket, bytes.slice().buffer as ArrayBuffer);
    },
    plant: (change) => { internals().ydoc.transact(() => change(internals().ydoc), null); },
    save: () => live.alarm(),
    settled: async () => { while (background.length > 0) await background.shift(); },
    evict: open,
    dump: () => Object.fromEntries(SAVED_TABLES.map((table) => [
      table, memory.raw.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>,
    ])),
  };
}

/** The maps of a root array, in array order. */
export function mapsOf(doc: Y.Doc, root: string): Y.Map<unknown>[] {
  return doc.getArray<Y.Map<unknown>>(root).toArray();
}

/** The map of `root` holding `value` at `key`. */
export function mapWhere(doc: Y.Doc, root: string, key: string, value: unknown): Y.Map<unknown> {
  const found = mapsOf(doc, root).find((m) => m.get(key) === value);
  if (found === undefined) throw new Error(`no ${root} with ${key} ${String(value)}`);
  return found;
}

export function childMaps(map: Y.Map<unknown>, key: "steps" | "layers"): Y.Map<unknown>[] {
  return (map.get(key) as Y.Array<Y.Map<unknown>>).toArray();
}

/** Put `text` at the end of a prose field. */
export function type(map: Y.Map<unknown>, field: string, text: string): void {
  const held = map.get(field) as Y.Text;
  held.insert(held.length, text);
}

/** A map holding `fields`, each string named in `prose` as a Y.Text. */
export function newMap(fields: Record<string, unknown>, proseFields: Record<string, string> = {}): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  for (const [key, value] of Object.entries(fields)) map.set(key, value);
  for (const [key, value] of Object.entries(proseFields)) map.set(key, new Y.Text(value));
  return map;
}
