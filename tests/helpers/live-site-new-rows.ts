/**
 * One new row in each entity a save writes, as the editors create them: with a
 * client's temporary id and no row id.
 *
 * @version v1.5.8-beta
 */

import * as Y from "yjs";
import { childMaps, mapWhere, newMap } from "./live-site";

export function addRowOfEach(doc: Y.Doc): void {
  const layer = (n: string) => newMap(
    { _id: null, _temp_id: `t-layer-${n}`, order_key: "z1", created_by: 1 },
    { title: "New layer", button_label: "More", content: "" },
  );
  const step = (n: string) => {
    const map = newMap(
      { _id: null, _temp_id: `t-step-${n}`, order_key: "z1", kind: "media", object_id: "object-1", x: 0.5, y: 0.5, zoom: 1, page: "", clip_start: "", clip_end: "", loop: "", extra_columns: "", created_by: 1 },
      { question: "New step", answer: "", alt_text: "" },
    );
    map.set("layers", Y.Array.from([layer(n)]));
    return map;
  };
  const story = newMap(
    { _id: null, _temp_id: "t-story", story_id: "story-new", order_key: "z1", private: false, draft: false, show_sections: false, created_by: 1 },
    { title: "New story", subtitle: "", byline: "" },
  );
  story.set("steps", Y.Array.from([step("a")]));
  const first = mapWhere(doc, "stories", "story_id", "story-1");
  (first.get("steps") as Y.Array<unknown>).push([step("b")]);
  (childMaps(first, "steps")[0].get("layers") as Y.Array<unknown>).push([layer("c")]);
  doc.getArray("stories").push([story]);
  doc.getArray("objects").push([newMap(
    { _id: null, _temp_id: "t-object", object_id: "object-new", order_key: "z1", source_url: "", thumbnail: "", dimensions: "", extra_columns: "", featured: false, image_available: false, _validation_state: "valid", created_by: 1 },
    { title: "New object", creator: "", description: "", alt_text: "", period: "", year: "", object_type: "", subjects: "", source: "", credit: "" },
  )]);
  doc.getArray("glossary").push([newMap(
    { _id: null, _temp_id: "t-term", term_id: "term-new", order_key: "z1", created_by: 1 },
    { title: "New term", definition: "" },
  )]);
  doc.getArray("pages").push([newMap(
    { _id: null, _temp_id: "t-page", slug: "page-new", order_key: "z1", created_by: 1 },
    { title: "New page", body: "" },
  )]);
}
