/**
 * Sequences of edits and saves, each ending in the content a save wrote.
 *
 * `SEQUENCES` covers what moves a row other than typing in it: rows added,
 * deleted and restored with their children, reordered, renamed into a key
 * another row holds, held at D1's value, written directly, and owed after a
 * refused statement. `runSequence` answers the saved tables, each blob as the
 * document it encodes, since its bytes carry random client ids.
 *
 * The importing spec mocks `cloudflare:workers` and freezes `Date`.
 *
 * @version v1.5.8-beta
 */

import { vi } from "vitest";
import * as Y from "yjs";
import {
  ANA, LUZ, SITE_ID, SMALL_SITE, childMaps, mapWhere, mapsOf, newMap, openSite, type,
  type LiveSite,
} from "./live-site";
import { addRowOfEach } from "./live-site-new-rows";
import { refuseStatement } from "./refuse-statement";

export interface Sequence {
  name: string;
  /** Refuse the first statement matching this, once the site is open and armed. */
  refuse?: RegExp;
  run: (site: LiveSite, arm: () => void) => Promise<void>;
}

const START = Date.parse("2026-03-01T10:00:00.000Z");

/** A save thirty seconds on, as the alarm runs them. */
export async function nextSave(site: LiveSite): Promise<void> {
  vi.setSystemTime(Date.now() + 30_000);
  await site.save();
}

const story = (doc: Y.Doc, id: string) => mapWhere(doc, "stories", "story_id", id);
const steps = (doc: Y.Doc, id: string) => story(doc, id).get("steps") as Y.Array<Y.Map<unknown>>;

/** Take the map at `at` out of `from`, and answer what puts it back as it was. */
function removeForUndo(from: Y.Array<Y.Map<unknown>>, at: number): (to: Y.Array<Y.Map<unknown>>) => void {
  const kept = from.get(at).clone();
  from.delete(at, 1);
  return (to) => { to.insert(at, [kept]); };
}

function swap(doc: Y.Doc, root: string, key: string, a: string, b: string): void {
  const [first, second] = [mapWhere(doc, root, key, a), mapWhere(doc, root, key, b)];
  first.set(key, b);
  second.set(key, a);
}

export const SEQUENCES: readonly Sequence[] = [
  {
    name: "text in every kind of row",
    run: async (site) => {
      await site.edit(ANA, (d) => type(story(d, "story-1"), "title", " more"));
      await nextSave(site);
      await site.edit(LUZ, (d) => {
        type(steps(d, "story-1").get(1), "answer", " more");
        type(childMaps(steps(d, "story-2").get(0), "layers")[1], "content", " more");
        type(mapsOf(d, "objects")[3], "description", " more");
        type(mapsOf(d, "glossary")[2], "definition", " more");
        type(mapsOf(d, "pages")[1], "body", " more");
      });
      await nextSave(site);
      await site.edit(ANA, (d) => {
        type(d.getMap("config") as Y.Map<unknown>, "title", " more");
        type(d.getMap("config").get("landing") as Y.Map<unknown>, "welcome_body", " more");
      });
      await nextSave(site);
    },
  },
  {
    name: "saves with nothing changed, before and after an eviction",
    run: async (site) => {
      await site.edit(ANA, (d) => type(story(d, "story-1"), "title", " more"));
      await nextSave(site);
      await nextSave(site);
      await site.evict();
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a new row of each kind, then an edit to them",
    run: async (site) => {
      await site.edit(ANA, addRowOfEach);
      await nextSave(site);
      await site.edit(LUZ, (d) => {
        type(story(d, "story-new"), "title", " more");
        type(steps(d, "story-new").get(0), "question", " more");
        type(mapWhere(d, "pages", "slug", "page-new"), "body", "Text");
      });
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a story deleted, saved, restored and saved",
    run: async (site) => {
      let restore: ReturnType<typeof removeForUndo> | undefined;
      site.plant((d) => { restore = removeForUndo(d.getArray("stories"), 1); });
      await nextSave(site);
      await nextSave(site);
      site.plant((d) => restore?.(d.getArray("stories")));
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a step and a layer deleted, saved, restored and saved",
    run: async (site) => {
      const restores: Array<(d: Y.Doc) => void> = [];
      site.plant((d) => {
        const step = removeForUndo(steps(d, "story-1"), 0);
        restores.push((live) => step(steps(live, "story-1")));
        const layers = (live: Y.Doc) => steps(live, "story-2").get(1).get("layers") as Y.Array<Y.Map<unknown>>;
        const layer = removeForUndo(layers(d), 0);
        restores.push((live) => layer(layers(live)));
      });
      await nextSave(site);
      site.plant((d) => { for (const restore of restores) restore(d); });
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a row of each flat kind deleted and restored",
    run: async (site) => {
      const roots = ["objects", "glossary", "pages"];
      const restores: Array<(d: Y.Doc) => void> = [];
      site.plant((d) => {
        for (const root of roots) {
          const restore = removeForUndo(d.getArray(root), 1);
          restores.push((live) => restore(live.getArray(root)));
        }
      });
      await nextSave(site);
      site.plant((d) => { for (const restore of restores) restore(d); });
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "the last row moved first, one order key written",
    run: async (site) => {
      await site.edit(ANA, (d) => {
        steps(d, "story-1").get(3).set("order_key", "Zz1");
        mapsOf(d, "stories")[2].set("order_key", "Zz1");
        mapsOf(d, "pages")[2].set("order_key", "Zz1");
        childMaps(steps(d, "story-2").get(0), "layers")[1].set("order_key", "Zz1");
      });
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "two rows of each keyed kind exchange keys",
    run: async (site) => {
      site.plant((d) => {
        swap(d, "stories", "story_id", "story-1", "story-2");
        swap(d, "objects", "object_id", "object-3", "object-4");
        swap(d, "glossary", "term_id", "term-2", "term-3");
        swap(d, "pages", "slug", "page-1", "page-2");
      });
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a new page takes a deleted page's slug",
    run: async (site) => {
      await site.edit(ANA, (d) => {
        d.getArray("pages").delete(1, 1);
        d.getArray("pages").push([newMap(
          { _id: null, _temp_id: "t-again", slug: "page-2", order_key: "z1", created_by: LUZ },
          { title: "Again", body: "New" },
        )]);
      });
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a page adoption refused once, then landed",
    refuse: /^UPDATE project_pages SET created_by/,
    run: async (site, arm) => {
      await site.edit(ANA, (d) => {
        d.getArray("pages").delete(1, 1);
        d.getArray("pages").push([newMap(
          { _id: null, _temp_id: "t-again", slug: "page-2", order_key: "z1", created_by: LUZ },
          { title: "Again", body: "New" },
        )]);
      });
      arm();
      await nextSave(site).catch(() => undefined);
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a step INSERT refused once, then an idle save",
    refuse: /^INSERT INTO steps/,
    run: async (site, arm) => {
      await site.edit(ANA, addRowOfEach);
      arm();
      await nextSave(site);
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a row batch refused once, then an idle save",
    refuse: /^UPDATE stories SET story_id/,
    run: async (site, arm) => {
      await site.edit(ANA, (d) => type(story(d, "story-1"), "title", " more words"));
      arm();
      await nextSave(site).catch(() => undefined);
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a session with no edits",
    run: async (site) => {
      site.internals().newSessions.add(LUZ);
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a direct write to columns the document owns",
    run: async (site) => {
      site.memory.raw.exec(
        "UPDATE stories SET private = 1, title = 'direct' WHERE id = 1; UPDATE steps SET x = 0.9 WHERE id = 2;" +
        "UPDATE layers SET content = NULL WHERE id = 3; UPDATE objects SET featured = 1 WHERE id = 2;" +
        "UPDATE glossary_terms SET title = 'direct' WHERE id = 2; UPDATE project_pages SET body = 'direct' WHERE id = 2;" +
        "UPDATE project_config SET theme = 'direct'; UPDATE project_landing SET stories_intro = 'direct';",
      );
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "a direct write to columns D1 owns",
    run: async (site) => {
      site.memory.raw.exec(
        "UPDATE stories SET source_path = 'x.csv', extra_columns = '{}' WHERE id = 1;" +
        "UPDATE objects SET origin = 'compositor', missing_from_repo = 1, created_by = 2 WHERE id = 2;" +
        "UPDATE glossary_terms SET related_terms = 'term-9', extra_columns = '{}' WHERE id = 2;" +
        "UPDATE project_pages SET frontmatter_source = 'other' WHERE id = 2;" +
        "UPDATE project_config SET telar_version = '9.9.9', glossary_kinds_json = '[1]', answer_word_limit = 7;",
      );
      await nextSave(site);
      await site.edit(ANA, (d) => {
        type(story(d, "story-1"), "title", " more");
        type(mapsOf(d, "objects")[1], "title", " more");
        type(mapsOf(d, "glossary")[1], "title", " more");
        type(mapsOf(d, "pages")[1], "title", " more");
        type(d.getMap("config") as Y.Map<unknown>, "title", " more");
      });
      await nextSave(site);
    },
  },
  {
    name: "a course left while the site is open",
    run: async (site) => {
      site.memory.raw.exec(`UPDATE projects SET parent_project_id = NULL WHERE id = ${SITE_ID}`);
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "values the document cannot give, held at D1's",
    run: async (site) => {
      site.plant((d) => {
        story(d, "story-1").set("title", 7);
        mapsOf(d, "objects")[1].set("creator", 7);
        d.getMap("config").set("url", 7);
        d.getMap("config").set("google_sheets_enabled", "yes");
        (d.getMap("config").get("landing") as Y.Map<unknown>).set("stories_heading", 7);
      });
      await nextSave(site);
      await site.edit(ANA, (d) => type(story(d, "story-1"), "subtitle", "more"));
      await nextSave(site);
    },
  },
  {
    name: "switches, numbers and blanks",
    run: async (site) => {
      await site.edit(ANA, (d) => {
        story(d, "story-1").set("private", true);
        story(d, "story-2").set("draft", true);
        const step = steps(d, "story-1").get(0);
        step.set("x", null);
        step.set("zoom", 2.5);
        step.set("page", "3");
        step.set("extra_columns", "");
        mapsOf(d, "objects")[2].set("featured", true);
        d.getMap("config").set("featured_count", 6);
        d.getMap("config").set("collection_mode", true);
      });
      await nextSave(site);
      await site.edit(LUZ, (d) => {
        story(d, "story-1").set("private", false);
        steps(d, "story-1").get(0).set("zoom", 0);
      });
      await nextSave(site);
      await nextSave(site);
    },
  },
  {
    name: "two terms under one held id",
    run: async (site) => {
      await site.edit(ANA, (d) => {
        for (const at of [0, 1]) mapsOf(d, "glossary")[at].set("term_id", "#note");
      });
      await nextSave(site);
      await site.edit(ANA, (d) => swap(d, "glossary", "term_id", "term-3", "term-4"));
      await nextSave(site);
      await nextSave(site);
    },
  },
];

/** What the site's tables hold after one sequence, and the document its blob encodes. */
export async function runSequence(sequence: Sequence): Promise<ReturnType<LiveSite["dump"]>> {
  vi.setSystemTime(START);
  const refusal = refuseStatement(sequence.refuse ?? /^$/);
  const site = await openSite(SMALL_SITE, { wrap: refusal.wrap });
  await nextSave(site);
  await sequence.run(site, refusal.arm);
  const tables = site.dump();
  for (const row of tables.projects) {
    if (!(row.yjs_state instanceof Uint8Array)) continue;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, row.yjs_state);
    row.yjs_state = Object.fromEntries(
      ["stories", "objects", "glossary", "pages"].map((root) => [root, doc.getArray(root).toJSON()]),
    );
  }
  return tables;
}
