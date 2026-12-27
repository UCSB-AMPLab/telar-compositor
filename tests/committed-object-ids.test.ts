/**
 * An object an upload or an Objects-page save put on GitHub, removed from the
 * Compositor before the next publish. The Publish page names the removal and
 * offers the publish that carries it out, on a published site and on one never
 * published. The statements run against the migrated schema.
 *
 * @version v1.5.8-beta
 */

import { beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { recordCommittedObjectIds, replaceCommittedObjectId } from "~/lib/committed-object-ids.server";
import {
  computeChangeSummary, ENTITY_HASHES_VERSION, importBaselineOf,
  type CurrentPublishState, type EntityHashes, type PublishSnapshot,
} from "~/lib/publish.server";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";

const hashes = (objects: string[]): EntityHashes => ({
  version: ENTITY_HASHES_VERSION, pages: {}, stories: {}, glossary: {},
  objects: Object.fromEntries(objects.map((id) => [id, `h-${id}`])),
  navigation: "", landing: "", settings: "", objectOrder: JSON.stringify(objects),
});
const state = (objects: string[]): CurrentPublishState => ({
  entityHashes: hashes(objects), config: null, stories: [], pages: [], glossary: [], allStoryIds: [],
  objects: objects.map((object_id) => ({ object_id, title: object_id })),
});
const snapshotOf = (objects: string[]): PublishSnapshot => ({
  story_ids: [], object_ids: objects, config_hash: "", landing_hash: "", entity_hashes: hashes(objects),
});

let memory: MemoryD1;
let db: Parameters<typeof recordCommittedObjectIds>[0];
const run = (sql: string, ...params: unknown[]) => asD1(memory).prepare(sql).bind(...params).run();
const stored = async () => (await asD1(memory).prepare("SELECT publish_snapshot s, import_baseline b FROM projects WHERE id = 1")
  .first<{ s: string | null; b: string | null }>())!;
const removedNow = async (current: string[]) => {
  const { s, b } = await stored();
  return computeChangeSummary(state(current), s === null ? null : (JSON.parse(s) as PublishSnapshot), importBaselineOf(b));
};

beforeEach(async () => {
  memory = createMemoryD1();
  db = drizzle(asD1(memory)) as never;
  await run("INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at) " +
    "VALUES (1, 1, 'u', 'e', 'e', '2099-01-01', '2099-01-01')");
  await run("INSERT INTO projects (id, user_id, github_repo_full_name, installation_id, publish_snapshot, import_baseline) VALUES (1, 1, 'o/r', 1, ?, ?)",
    JSON.stringify(snapshotOf(["a"])), JSON.stringify(hashes(["a"])));
});

describe("removing an object committed since the last publish", () => {
  it("is named, and is something to publish, when it is the only change", async () => {
    expect((await removedNow(["a"])).isUpToDate).toBe(true);
    await recordCommittedObjectIds(db, 1, ["a", "up"]);
    const summary = await removedNow(["a"]);
    expect(summary.objects.deleted).toEqual([{ object_id: "up", title: null }]);
    expect(summary.isUpToDate).toBe(false);
  });

  it("is named on a site never published", async () => {
    await run("UPDATE projects SET publish_snapshot = NULL WHERE id = 1");
    await recordCommittedObjectIds(db, 1, ["a", "up"]);
    expect((await stored()).s).toBeNull();
    expect((await removedNow(["a"])).objects.deleted).toEqual([{ object_id: "up", title: null }]);
  });

  it("is named once where the publish recorded the object too", async () => {
    await recordCommittedObjectIds(db, 1, ["a", "up"]);
    expect((await removedNow([])).objects.deleted.map((o) => o.object_id)).toEqual(["a", "up"]);
  });

  it("is not named once a later commit's sheet leaves the object out", async () => {
    await recordCommittedObjectIds(db, 1, ["a", "up"]);
    await recordCommittedObjectIds(db, 1, ["a"]);
    expect((await removedNow(["a"])).isUpToDate).toBe(true);
  });

  it("is not named for an object still there", async () => {
    await recordCommittedObjectIds(db, 1, ["a", "up"]);
    const summary = await removedNow(["a", "up"]);
    expect(summary.objects.deleted).toEqual([]);
    expect(summary.objects.new.map((o) => o.object_id)).toEqual(["up"]);
  });
});

describe("the recorded ids after a deletion from the repository or a rename", () => {
  it("drop the deleted id", async () => {
    await recordCommittedObjectIds(db, 1, ["a", "up"]);
    await replaceCommittedObjectId(db, 1, "up");
    expect((await removedNow(["a"])).isUpToDate).toBe(true);
  });

  it("hold the new id in the old one's place", async () => {
    await recordCommittedObjectIds(db, 1, ["a", "up"]);
    await replaceCommittedObjectId(db, 1, "up", "renamed");
    expect((await removedNow(["a", "renamed"])).objects.deleted).toEqual([]);
    expect((await removedNow(["a"])).objects.deleted).toEqual([{ object_id: "renamed", title: null }]);
  });

  it("stay absent where no commit recorded any", async () => {
    const before = await stored();
    await replaceCommittedObjectId(db, 1, "a", "z");
    expect(await stored()).toEqual(before);
  });
});

it("changes nothing else in the records, and leaves text that is not JSON as it is", async () => {
  await recordCommittedObjectIds(db, 1, ['quo"te']);
  const { s, b } = await stored();
  expect(JSON.parse(s!)).toEqual({ ...snapshotOf(["a"]), committed_object_ids: ['quo"te'] });
  expect(JSON.parse(b!)).toEqual({ ...hashes(["a"]), committed_object_ids: ['quo"te'] });
  await run("UPDATE projects SET publish_snapshot = '{broken', import_baseline = NULL WHERE id = 1");
  await recordCommittedObjectIds(db, 1, ["a"]);
  await replaceCommittedObjectId(db, 1, "a");
  expect(await stored()).toEqual({ s: "{broken", b: null });
});
