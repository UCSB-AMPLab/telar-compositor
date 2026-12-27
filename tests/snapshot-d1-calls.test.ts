/**
 * What a save asks of D1, and that asking less loses nothing.
 *
 * A save reads every row it compares against in one round trip and writes only
 * the rows whose values differ. The first half of this file caps the round
 * trips. The second holds the saves to the same tables a save that writes every
 * row leaves, over the sequences of `live-site-sequences.ts`, and pins one by
 * one the cases where a row left out would be work lost.
 *
 * @version v1.5.8-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as SavedRows from "../workers/saved-rows";

const { everyRow } = vi.hoisted(() => ({ everyRow: { on: false } }));

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(public ctx: unknown, public env: unknown) {}
  },
}));

// With `everyRow.on`, no write is ever found redundant.
vi.mock("../workers/saved-rows", async (original) => {
  const actual = await original<typeof SavedRows>();
  const unless = <A extends unknown[]>(decide: (...args: A) => boolean) =>
    (...args: A) => !everyRow.on && decide(...args);
  return {
    ...actual,
    leavesRow: unless(actual.leavesRow),
    holdsDocument: unless(actual.holdsDocument),
    timeCreditStands: unless(actual.timeCreditStands),
    contributionStands: unless(actual.contributionStands),
  };
});

import {
  ANA, LUZ, SITE_ID, SMALL_SITE, childMaps, mapWhere, mapsOf, openSite, type,
  type LiveSite, type SiteSize,
} from "./helpers/live-site";
import { addRowOfEach } from "./helpers/live-site-new-rows";
import { SEQUENCES, nextSave, runSequence } from "./helpers/live-site-sequences";
import { ROW_BATCH, refuseStatement } from "./helpers/refuse-statement";
import { measureReads } from "./helpers/d1-read-size";
import { contributionStands, timeCreditStands, writes, writesUnlessNull } from "../workers/saved-rows";

beforeEach(() => {
  everyRow.on = false;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-03-01T10:00:00.000Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A site open and saved once, so D1 holds what the document renders. */
async function savedSite(
  options: Parameters<typeof openSite>[1] = {}, size: SiteSize = SMALL_SITE,
): Promise<LiveSite> {
  const site = await openSite(size, options);
  await nextSave(site);
  site.d1.reset();
  return site;
}

const rows = (site: LiveSite, sql: string) => site.memory.raw.prepare(sql).all() as Array<Record<string, unknown>>;
const row = (site: LiveSite, sql: string) => rows(site, sql)[0];
const editTitle = (site: LiveSite) =>
  site.edit(ANA, (d) => type(mapWhere(d, "stories", "story_id", "story-1"), "title", " more"));
/** The entity UPDATEs, by table, among everything sent. */
const updated = (site: LiveSite) => site.d1.calls.flatMap((c) => c.statements)
  .map((sql) => /^UPDATE (\w+) SET/.exec(sql)?.[1])
  .filter((table) => table !== undefined && table !== "projects");

describe("the round trips of a save", () => {
  it("are four after a text edit: the row's tags, the reads, the blob and the changed rows", async () => {
    const site = await savedSite();
    await editTitle(site);
    site.d1.reset();
    await nextSave(site);
    expect(site.d1.trips).toBe(4);
    expect(updated(site)).toEqual(["stories", "project_members"]);
  });

  it("are two when nothing changed, warm or evicted, and nothing is written", async () => {
    const site = await savedSite();
    await editTitle(site);
    await nextSave(site);
    for (const evicted of [false, true]) {
      if (evicted) await site.evict();
      const before = site.dump();
      site.d1.reset();
      await nextSave(site);
      expect(site.d1.trips).toBe(2);
      expect(site.d1.calls.flatMap((c) => c.statements).every((sql) => sql.startsWith("SELECT "))).toBe(true);
      expect(site.dump()).toEqual(before);
    }
  });

  it("add one per new row, whose id comes back from its own INSERT", async () => {
    const site = await savedSite();
    await site.edit(ANA, addRowOfEach);
    site.d1.reset();
    await nextSave(site);
    const inserts = site.d1.calls.filter((c) => c.statements.length === 1 && c.statements[0].startsWith("INSERT "));
    expect(inserts).toHaveLength(9);
    expect(site.d1.trips).toBe(4 + 9);
  });

  it("do not grow with the site", async () => {
    const site = await savedSite({}, { ...SMALL_SITE, stories: 9, steps: 9, objects: 60, terms: 30 });
    await editTitle(site);
    site.d1.reset();
    await nextSave(site);
    expect(site.d1.trips).toBe(4);
  });

  it("are eight when an evicted site loads", async () => {
    const site = await savedSite();
    await site.evict();
    expect(site.d1.trips).toBe(8);
  });

  it("carry the text of the site once, and never its blob", async () => {
    const reads = measureReads();
    const site = await savedSite({ wrap: reads.wrap }, { ...SMALL_SITE, prose: 2000 });
    const fields = SMALL_SITE.stories * SMALL_SITE.steps * (1 + SMALL_SITE.layers)
      + SMALL_SITE.objects + SMALL_SITE.terms + SMALL_SITE.pages;
    reads.reset();
    await nextSave(site);
    expect(reads.bytes()).toBeGreaterThan(fields * 2000);
    expect(reads.bytes()).toBeLessThan(fields * 2000 * 1.5);
  });
});

describe("the tables a save leaves", () => {
  /** Without the stamps and counters that only say a write was sent. */
  function content(tables: Awaited<ReturnType<typeof runSequence>>) {
    const without = (table: string, ...columns: string[]) => {
      for (const held of tables[table]) for (const column of columns) delete held[column];
    };
    without("projects", "updated_at", "yjs_write");
    without("project_config", "updated_at");
    without("project_landing", "updated_at");
    without("entity_contributors", "id");
    return tables;
  }

  it.each(SEQUENCES.map((s) => [s.name, s] as const))("are those of a save that writes every row: %s", async (_name, sequence) => {
    everyRow.on = true;
    const all = content(await runSequence(sequence));
    everyRow.on = false;
    expect(content(await runSequence(sequence))).toEqual(all);
  });
});

describe("an edit that arrives while a save runs", () => {
  it.each([
    ["the reads", /^SELECT id, story_id, /],
    ["a new object's INSERT, after the stories were visited", /^INSERT INTO objects/],
    ["the blob write", /^UPDATE projects SET yjs_state/],
    ["the batch of rows", ROW_BATCH],
  ])("during %s is in D1 after the next save", async (_label, pattern) => {
    let site: LiveSite | undefined;
    let arrive = false;
    // Never refuses: the pattern is asked of each statement as it is sent.
    const during = refuseStatement({
      test: (sql: string) => {
        if (arrive && pattern.test(sql)) {
          arrive = false;
          site!.plant((d) => type(mapWhere(d, "stories", "story_id", "story-1"), "title", " late"));
        }
        return false;
      },
    } as RegExp);
    during.arm();
    site = await savedSite({ wrap: during.wrap });
    await site.edit(ANA, addRowOfEach);
    arrive = true;
    await nextSave(site);
    expect(arrive).toBe(false);
    await nextSave(site);
    expect(row(site, "SELECT title FROM stories WHERE id = 1").title).toBe("Story 1 late");
  });
});

describe("work a save could not finish", () => {
  it("inserts a refused row at the next save, though nothing was edited since", async () => {
    const refusal = refuseStatement(/^INSERT INTO steps/);
    const site = await savedSite({ wrap: refusal.wrap });
    await site.edit(ANA, addRowOfEach);
    refusal.arm();
    await nextSave(site);
    expect(site.internals().snapshotInsertFailures).toHaveLength(1);
    expect(rows(site, "SELECT id FROM steps WHERE question = 'New step'")).toHaveLength(1);
    await nextSave(site);
    expect(rows(site, "SELECT id FROM steps WHERE question = 'New step'")).toHaveLength(2);
    expect(rows(site, "SELECT id FROM layers WHERE title = 'New layer'")).toHaveLength(3);
    expect(site.internals().snapshotInsertFailures).toEqual([]);
  });

  it("leaves one row for an INSERT that landed and whose id never came back", async () => {
    let lose = false;
    const losing = (d1: D1Database): D1Database => ({
      batch: (s: D1PreparedStatement[]) => d1.batch(s),
      prepare: (sql: string) => {
        const statement = d1.prepare(sql);
        if (!lose || !sql.startsWith("INSERT INTO steps")) return statement;
        lose = false;
        return { bind: (...args: unknown[]) => ({
          run: async () => { await statement.bind(...args).run(); throw new Error("D1_ERROR: acknowledgement lost"); },
        }) };
      },
    }) as unknown as D1Database;
    const site = await savedSite({ wrap: losing });
    await site.edit(ANA, addRowOfEach);
    lose = true;
    await nextSave(site);
    expect(lose).toBe(false);
    await nextSave(site);
    await nextSave(site);
    const held = rows(site, "SELECT id FROM steps WHERE question = 'New step' ORDER BY id").map((r) => r.id);
    const inDocument = mapsOf(site.doc(), "stories").flatMap((s) => childMaps(s, "steps"))
      .filter((s) => String(s.get("question")) === "New step").map((s) => s.get("_id"));
    expect(held).toEqual([...inDocument].sort());
    expect(held).toHaveLength(2);
  });

  it("sends the rows of a refused batch again when the blob is already in D1", async () => {
    const refusal = refuseStatement(ROW_BATCH);
    const site = await savedSite({ wrap: refusal.wrap });
    await editTitle(site);
    refusal.arm();
    await expect(nextSave(site)).rejects.toThrow(/batch failed/);
    expect(row(site, "SELECT title FROM stories WHERE id = 1").title).toBe("Story 1");
    site.d1.reset();
    await nextSave(site);
    expect(row(site, "SELECT title FROM stories WHERE id = 1").title).toBe("Story 1 more");
    expect(site.d1.calls.flatMap((c) => c.statements).filter((sql) => /SET yjs_state/.test(sql))).toEqual([]);
  });

  it("credits words, time and the session of a refused batch once", async () => {
    const refusal = refuseStatement(ROW_BATCH);
    const site = await savedSite({ wrap: refusal.wrap });
    site.internals().newSessions.add(ANA);
    await site.edit(ANA, (d) => type(mapWhere(d, "stories", "story_id", "story-1"), "title", " two words"));
    refusal.arm();
    await expect(nextSave(site)).rejects.toThrow(/batch failed/);
    const credits = () => ({
      words: rows(site, "SELECT words_written FROM entity_contributors").map((r) => r.words_written),
      seconds: row(site, `SELECT editing_seconds FROM member_editing_time WHERE user_id = ${ANA}`).editing_seconds,
      sessions: JSON.parse(String(row(site, `SELECT contributions FROM project_members WHERE user_id = ${ANA}`).contributions)).sessions,
    });
    expect(credits()).toEqual({ words: [], seconds: 60, sessions: 1 });
    await nextSave(site);
    const paid = credits();
    expect(paid.words).toEqual([2]);
    expect(paid.seconds).toBeGreaterThan(60);
    expect(paid.sessions).toBe(2);
    await nextSave(site);
    expect(credits()).toEqual(paid);
  });

  it("completes the retirement a landed blob write stopped short of", async () => {
    const site = await savedSite();
    await editTitle(site);
    const logged = () => [...site.storage.held.keys()].filter((key) => key.startsWith("log:")).length;
    expect(logged()).toBeGreaterThan(0);
    const internals = site.internals() as unknown as { settleExactBase: (generation: number, seq: number) => Promise<void> };
    vi.spyOn(internals, "settleExactBase").mockRejectedValueOnce(new Error("storage down"));
    await expect(nextSave(site)).rejects.toThrow(/storage down/);
    expect(row(site, "SELECT title FROM stories WHERE id = 1").title).toBe("Story 1");
    // As the save alone does it: the alarm's own maintenance retires the log too.
    await (site.instance() as unknown as { snapshotToD1: () => Promise<void> }).snapshotToD1();
    expect(logged()).toBe(0);
    expect(row(site, "SELECT title FROM stories WHERE id = 1").title).toBe("Story 1 more");
  });
});

describe("a page that took over a deleted page's row", () => {
  it("is written again after a refused batch, with who created it, though the row was equal", async () => {
    const refusal = refuseStatement(ROW_BATCH);
    const site = await savedSite({ wrap: refusal.wrap });
    site.plant((d) => {
      const pages = d.getArray<ReturnType<typeof mapsOf>[number]>("pages");
      const again = pages.get(1).clone();
      again.set("_id", null);
      again.set("created_by", LUZ);
      pages.delete(1, 1);
      pages.insert(1, [again]);
    });
    refusal.arm();
    await expect(nextSave(site)).rejects.toThrow(/batch failed/);
    site.d1.reset();
    await nextSave(site);
    expect(updated(site)).toEqual(["project_pages", "project_pages"]);
    expect(row(site, "SELECT created_by FROM project_pages WHERE slug = 'page-2'").created_by).toBe(LUZ);
  });
});

describe("a session with no edits", () => {
  it("is recorded, once", async () => {
    const site = await savedSite();
    site.internals().newSessions.add(LUZ);
    await nextSave(site);
    await nextSave(site);
    expect(JSON.parse(String(row(site, `SELECT contributions FROM project_members WHERE user_id = ${LUZ}`).contributions)).sessions).toBe(2);
    expect(site.internals().newSessions.size).toBe(0);
  });

  it("waits for a member whose row the save did not read", async () => {
    const site = await savedSite();
    site.memory.raw.exec(`DELETE FROM project_members WHERE user_id = ${LUZ}`);
    site.internals().newSessions.add(LUZ);
    await nextSave(site);
    expect(site.internals().newSessions.has(LUZ)).toBe(true);
    site.memory.raw.exec(`INSERT INTO project_members (project_id, user_id, role) VALUES (${SITE_ID}, ${LUZ}, 'collaborator')`);
    await nextSave(site);
    expect(JSON.parse(String(row(site, `SELECT contributions FROM project_members WHERE user_id = ${LUZ}`).contributions)).sessions).toBe(1);
  });
});

describe("rows that move without an edit of their own", () => {
  it("writes every dense position when one order key changed", async () => {
    const site = await savedSite();
    await site.edit(ANA, (d) => {
      childMaps(mapWhere(d, "stories", "story_id", "story-1"), "steps")[3].set("order_key", "Zz1");
    });
    await nextSave(site);
    expect(rows(site, "SELECT id, step_number FROM steps WHERE story_id = 1 ORDER BY step_number"))
      .toEqual([4, 1, 2, 3].map((id, at) => ({ id, step_number: at + 1 })));
  });

  it("swaps two pages' slugs, though each is held by the other row", async () => {
    const site = await savedSite();
    site.plant((d) => {
      const [first, second] = mapsOf(d, "pages");
      first.set("slug", "page-2");
      second.set("slug", "page-1");
    });
    await nextSave(site);
    expect(rows(site, "SELECT id, slug FROM project_pages ORDER BY id"))
      .toEqual([{ id: 1, slug: "page-2" }, { id: 2, slug: "page-1" }, { id: 3, slug: "page-3" }]);
  });

  it("renames a row of each kind to an id no other row holds", async () => {
    const site = await savedSite();
    site.plant((d) => {
      mapsOf(d, "stories")[0].set("story_id", "renamed");
      mapsOf(d, "objects")[0].set("object_id", "renamed");
      mapsOf(d, "glossary")[0].set("term_id", "renamed");
      mapsOf(d, "pages")[0].set("slug", "renamed");
    });
    await nextSave(site);
    expect(row(site, "SELECT (SELECT story_id FROM stories WHERE id = 1) AS story, (SELECT object_id FROM objects WHERE id = 1) AS object, " +
      "(SELECT term_id FROM glossary_terms WHERE id = 1) AS term, (SELECT slug FROM project_pages WHERE id = 1) AS page"))
      .toEqual({ story: "renamed", object: "renamed", term: "renamed", page: "renamed" });
  });

  it("gives a term parked for others' renames its own id back, though its row was equal", async () => {
    const site = await savedSite();
    // Two terms share a held id, so the second counts as moving and is parked.
    site.plant((d) => { for (const at of [0, 1]) mapsOf(d, "glossary")[at].set("term_id", "#note"); });
    await nextSave(site);
    site.plant((d) => {
      mapsOf(d, "glossary")[2].set("term_id", "term-4");
      mapsOf(d, "glossary")[3].set("term_id", "term-3");
    });
    await nextSave(site);
    expect(rows(site, "SELECT term_id FROM glossary_terms ORDER BY id").map((r) => r.term_id))
      .toEqual(["#note", "#note", "term-4", "term-3", "term-5"]);
  });

  it("records who edited a row whose text ended as it began", async () => {
    const site = await savedSite();
    await site.edit(LUZ, (d) => type(mapWhere(d, "stories", "story_id", "story-1"), "subtitle", "By"));
    await nextSave(site);
    await site.edit(LUZ, (d) => type(mapWhere(d, "stories", "story_id", "story-1"), "title", "x"));
    await site.edit(LUZ, (d) => {
      const title = mapWhere(d, "stories", "story_id", "story-1").get("title") as unknown as { delete(at: number, n: number): void };
      title.delete("Story 1".length, 1);
    });
    const at = new Date().toISOString();
    await nextSave(site);
    expect(row(site, "SELECT title, last_edited_by, updated_at FROM stories WHERE id = 1"))
      .toEqual({ title: "Story 1", last_edited_by: LUZ, updated_at: at });
  });

  it("restores a deleted story with its steps and layers", async () => {
    const site = await savedSite();
    const text = "SELECT s.title, st.question, l.content FROM stories s JOIN steps st ON st.story_id = s.id " +
      "JOIN layers l ON l.step_id = st.id ORDER BY l.content";
    const before = rows(site, text);
    const kept = mapsOf(site.doc(), "stories")[1].clone();
    site.plant((d) => d.getArray("stories").delete(1, 1));
    await nextSave(site);
    expect(rows(site, text)).toHaveLength(before.length - SMALL_SITE.steps * SMALL_SITE.layers);
    site.plant((d) => d.getArray("stories").insert(1, [kept]));
    await nextSave(site);
    expect(rows(site, text)).toEqual(before);
  });
});

describe("what D1 holds that the document does not say", () => {
  it("takes the document's value again after a direct write", async () => {
    const site = await savedSite();
    const before = site.dump();
    site.memory.raw.exec(
      "UPDATE stories SET private = 1 WHERE id = 1; UPDATE steps SET x = 0.9, page = NULL WHERE id = 2;" +
      "UPDATE layers SET content = NULL WHERE id = 3; UPDATE objects SET featured = 1 WHERE id = 2;" +
      "UPDATE glossary_terms SET title = '' WHERE id = 2; UPDATE project_pages SET body = 'direct' WHERE id = 2;" +
      "UPDATE project_config SET theme = 'direct'; UPDATE project_landing SET stories_intro = 'direct';",
    );
    await nextSave(site);
    const after = site.dump();
    for (const table of ["stories", "steps", "layers", "objects", "glossary_terms", "project_pages"]) {
      expect(after[table]).toEqual(before[table]);
    }
    expect(after.project_config[0].theme).toBe(before.project_config[0].theme);
    expect(after.project_landing[0].stories_intro).toBe(before.project_landing[0].stories_intro);
  });

  it("keeps the columns only D1 has when their row is written", async () => {
    const site = await savedSite();
    site.memory.raw.exec(
      "UPDATE stories SET source_path = 'x.csv', extra_columns = '{\"a\":1}';" +
      "UPDATE objects SET origin = 'compositor', missing_from_repo = 1; UPDATE glossary_terms SET related_terms = 'term-9';" +
      "UPDATE project_pages SET frontmatter_source = 'other'; UPDATE project_config SET telar_version = '9.9.9', answer_word_limit = 7;",
    );
    await site.edit(ANA, (d) => {
      type(mapsOf(d, "stories")[0], "title", " more");
      type(mapsOf(d, "objects")[0], "title", " more");
      type(mapsOf(d, "glossary")[0], "title", " more");
      type(mapsOf(d, "pages")[0], "title", " more");
      type(d.getMap("config") as never, "title", " more");
    });
    await nextSave(site);
    expect(row(site, "SELECT title, source_path, extra_columns FROM stories WHERE id = 1"))
      .toEqual({ title: "Story 1 more", source_path: "x.csv", extra_columns: '{"a":1}' });
    expect(row(site, "SELECT title, origin, missing_from_repo FROM objects WHERE id = 1"))
      .toEqual({ title: "Object 1 more", origin: "compositor", missing_from_repo: 1 });
    expect(row(site, "SELECT title, related_terms FROM glossary_terms WHERE id = 1"))
      .toEqual({ title: "Term 1 more", related_terms: "term-9" });
    expect(row(site, "SELECT title, frontmatter_source FROM project_pages WHERE id = 1"))
      .toEqual({ title: "Page 1 more", frontmatter_source: "other" });
    expect(row(site, "SELECT title, telar_version, answer_word_limit FROM project_config"))
      .toEqual({ title: "Site more", telar_version: "9.9.9", answer_word_limit: 7 });
  });

  it("drops a course's marker when the site left the course while open", async () => {
    const site = await savedSite();
    expect(row(site, "SELECT course_project_id FROM objects WHERE id = 1").course_project_id).not.toBeNull();
    site.memory.raw.exec(`UPDATE projects SET parent_project_id = NULL WHERE id = ${SITE_ID}`);
    await nextSave(site);
    expect(row(site, "SELECT course_project_id FROM objects WHERE id = 1").course_project_id).toBeNull();
  });

  it("does not show the settings of a published site as changed because it is open", async () => {
    const site = await savedSite();
    // As a publish leaves it: later than every write so far.
    vi.setSystemTime(Date.now() + 1000);
    const published = new Date().toISOString();
    const changed = () => rows(site, `SELECT id FROM project_config WHERE updated_at > '${published}'`).length;
    await nextSave(site);
    await editTitle(site);
    await nextSave(site);
    expect(changed()).toBe(0);
    await site.edit(ANA, (d) => type(d.getMap("config") as never, "title", " more"));
    await nextSave(site);
    expect(changed()).toBe(1);
  });
});

describe("whether a write would change the row", () => {
  it("tells null from an empty string, and a column that was not read from either", () => {
    expect(writes("page", "").leaves("")).toBe(true);
    expect(writes("page", "").leaves(null)).toBe(false);
    expect(writes("page", null).leaves("")).toBe(false);
    expect(writes("page", null).leaves(undefined)).toBe(false);
    expect(writesUnlessNull("title", "").leaves(null)).toBe(false);
    expect(writesUnlessNull("title", null).leaves("kept")).toBe(true);
  });

  it("is so for any second, word or later stamp still owed", () => {
    const credit = { userId: ANA, editingSeconds: 0, writingSeconds: 0, lastChangeAt: "2026-03-02", lastWriteAt: null };
    const time = { last_change_at: "2026-03-02", last_write_at: null };
    expect(timeCreditStands(credit, time)).toBe(true);
    expect(timeCreditStands({ ...credit, editingSeconds: 1 }, time)).toBe(false);
    expect(timeCreditStands({ ...credit, writingSeconds: 1 }, time)).toBe(false);
    expect(timeCreditStands({ ...credit, lastChangeAt: "2026-03-03" }, time)).toBe(false);
    expect(timeCreditStands({ ...credit, lastWriteAt: "2026-03-01" }, time)).toBe(false);
    expect(timeCreditStands(credit, undefined)).toBe(false);

    const edits = { first: "2026-03-01", last: "2026-03-02", words: null };
    const held = { first_edit_at: "2026-03-01", last_edit_at: "2026-03-02", basis: null };
    expect(contributionStands(edits, held)).toBe(true);
    expect(contributionStands({ ...edits, words: 0 }, held)).toBe(false);
    expect(contributionStands({ ...edits, first: "2026-02-01" }, held)).toBe(false);
    expect(contributionStands({ ...edits, last: "2026-03-03" }, held)).toBe(false);
    expect(contributionStands(edits, { ...held, basis: "inferred" })).toBe(false);
    expect(contributionStands(edits, undefined)).toBe(false);
  });
});
