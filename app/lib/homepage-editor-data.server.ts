/**
 * loadHomepageEditorData — shared server helper that builds the
 * `HomepageEditorData` contract consumed by the `HomepageEditor` component.
 *
 * Extracted from the `_app.homepage.tsx` loader so BOTH surfaces can source
 * the same landing data:
 *   - `/homepage` and `/pages/index` (via the `_app.homepage.tsx` loader), and
 *   - the `/pages` two-column shell's pinned Home row, which reuses this
 *     helper in place.
 *
 * The v1.3.0 display-contract filtering of landing fields (null/liquid/legacy
 * → canned text / placeholder fallthrough) moved here verbatim from the
 * homepage loader. Behaviour is unchanged.
 *
 * A story's cover is the object the site shows for its first content step,
 * found as the framework matches a step to an object (`stepObjectResolver`),
 * so a step naming `map` has the object written `map.jpg` as its cover.
 *
 * @version v1.5.8-beta
 */

import { asc, and, eq, gt } from "drizzle-orm";
import { objectsSheetOrder } from "~/lib/objects.server";
import { stories, steps, project_config, objects, project_landing } from "~/db/schema";
import type { getDb } from "~/lib/db.server";
import { stepObjectResolver } from "~/lib/object-id";
import {
  WELCOME_BODY_LOCALISED,
  V121_FRONTMATTER_DEFAULTS,
} from "~/lib/v130-framework-labels";
import {
  welcomeTextOf,
  normalizeBody,
  V121_BODIES,
} from "~/lib/v130-ingest.server";
import type { HomepageEditorData } from "~/components/features/pages/HomepageEditor";

interface ProjectLike {
  id: number;
  github_pages_url?: string | null;
  last_synced_at?: string | null;
}

/**
 * The reads `loadHomepageEditorData` makes for `project`, and the function that
 * builds the editor's data from their answers, so a caller can send them in a
 * batch of its own. The content steps are read through their stories by
 * project, which gives the covers and the step counts alike.
 */
export function homepageEditorReads(db: ReturnType<typeof getDb>, project: ProjectLike) {
  const reads = [
    db.select().from(project_config).where(eq(project_config.project_id, project.id)).limit(1),
    db.select().from(project_landing).where(eq(project_landing.project_id, project.id)).limit(1),
    db.select().from(stories).where(eq(stories.project_id, project.id)).orderBy(asc(stories.order)),
    // In the order a publish writes them to objects.csv, which decides the row
    // a step shows where two share the site's id.
    db.select().from(objects).where(eq(objects.project_id, project.id)).orderBy(objectsSheetOrder()),
    db
      .select({ story_id: steps.story_id, step_number: steps.step_number, object_id: steps.object_id })
      .from(steps)
      .innerJoin(stories, eq(steps.story_id, stories.id))
      .where(and(eq(stories.project_id, project.id), gt(steps.step_number, 0)))
      .orderBy(asc(steps.step_number)),
  ] as const;

  const finish = (
    configRows: Awaited<(typeof reads)[0]>,
    landingRows: Awaited<(typeof reads)[1]>,
    projectStories: Awaited<(typeof reads)[2]>,
    projectObjects: Awaited<(typeof reads)[3]>,
    allContentSteps: Awaited<(typeof reads)[4]>,
  ): HomepageEditorData => {
    const config = configRows[0] ?? null;
    const landingRow = landingRows[0] ?? null;

    // Display contract: a field that still holds the framework default is
    // surfaced as `null` so the editor shows its placeholder instead of editable
    // boilerplate. welcome_body follows the same rule as the other landing
    // fields — the localized canned text is shown as the MarkdownEditor's
    // `placeholder` (see HomepageEditor), never injected as content. (Injecting
    // it previously broke collaborative editing: it seeded a stale value the DO
    // snapshot then clobbered with.) The five branches below recognise every
    // "still the framework default" shape: empty, v1.3.0 liquid block, legacy
    // v1.2.1 literal, and the byte-equal v1.3.0 canned EN/ES text.
    let landing = landingRow;
    if (landingRow) {
      // A row stored with the block ahead of the author's text shows the text.
      const welcomeBody = welcomeTextOf(landingRow.welcome_body);
      const welcomeIsDefault =
        welcomeBody.trim() === "" ||
        normalizeBody(welcomeBody) === normalizeBody(V121_BODIES.index) ||
        welcomeBody === WELCOME_BODY_LOCALISED.en ||
        welcomeBody === WELCOME_BODY_LOCALISED.es;
      landing = {
        ...landingRow,
        welcome_body: welcomeIsDefault ? null : welcomeBody,
        stories_heading:
          landingRow.stories_heading === V121_FRONTMATTER_DEFAULTS.stories_heading
            ? null
            : landingRow.stories_heading,
        objects_heading:
          landingRow.objects_heading === V121_FRONTMATTER_DEFAULTS.objects_heading
            ? null
            : landingRow.objects_heading,
        objects_intro:
          landingRow.objects_intro === V121_FRONTMATTER_DEFAULTS.objects_intro
            ? null
            : landingRow.objects_intro,
      };
    }

    const siteBaseUrl = config?.url
      ? `${config.url}${config.baseurl ?? ""}`
      : null;

    // Resolve cover thumbnails for stories from their lowest content step's object
    const coverSteps: { story_id: number; object_id: string | null }[] = [];
    const seenStories = new Set<number>();
    for (const row of allContentSteps) {
      if (!seenStories.has(row.story_id)) {
        seenStories.add(row.story_id);
        coverSteps.push({ story_id: row.story_id, object_id: row.object_id });
      }
    }

    const storyCoverObjectIds: Record<number, string> = {};
    for (const row of coverSteps) {
      if (row.object_id) storyCoverObjectIds[row.story_id] = row.object_id;
    }

    const showsFor = stepObjectResolver(projectObjects, config?.telar_version ?? null);
    const storyCoverMap: Record<
      number,
      { thumbnail: string | null; objectId: string; imageAvailable: boolean | null; sourceUrl: string | null }
    > = {};
    for (const [storyIdStr, stepObject] of Object.entries(storyCoverObjectIds)) {
      const cover = showsFor(stepObject);
      if (cover) {
        storyCoverMap[Number(storyIdStr)] = {
          thumbnail: cover.thumbnail,
          objectId: cover.object_id,
          imageAvailable: cover.image_available,
          sourceUrl: cover.source_url,
        };
      }
    }

    // Step counts per story (for StoryCard display)
    const storyStepCounts: Record<number, number> = {};
    for (const row of allContentSteps) {
      storyStepCounts[row.story_id] = (storyStepCounts[row.story_id] ?? 0) + 1;
    }

    return {
      project,
      config,
      landing,
      stories: projectStories,
      storyStepCounts,
      storyCoverMap,
      objects: projectObjects,
      siteBaseUrl,
    } as HomepageEditorData;
  };

  return { reads, finish };
}

export async function loadHomepageEditorData(
  db: ReturnType<typeof getDb>,
  project: ProjectLike,
): Promise<HomepageEditorData> {
  const { reads, finish } = homepageEditorReads(db, project);
  return finish(...(await db.batch(reads)));
}
