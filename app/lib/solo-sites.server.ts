/**
 * Deleting the sites that only the person deleting their account belongs to,
 * before the account itself.
 *
 * The middleware found the account in use when the request came in. It is
 * asked again before each site and after the last, because deleting an account
 * clears a suspension, and the person could then sign in to a new account.
 *
 * @version v1.6.0-beta
 */

import { eq } from "drizzle-orm";
import { projects } from "~/db/schema";
import { isSuspended } from "~/lib/account-state.server";
import { detachCourseChildren, evictMembers, notifyProjectDeleted } from "~/lib/course-membership.server";
import type { getDb } from "~/lib/db.server";
import { deleteProjectCascade } from "~/lib/import.server";

/**
 * Deletes every site that is the person's own, one at a time, and returns
 * their ids, or null when the account was suspended meanwhile: nothing more is
 * deleted then. Each deleted site's collaboration object is sent the notice.
 * The caller has made sure that nobody else belongs to them.
 *
 * A course among them is detached from its sites first. A detach or a cascade
 * that fails throws, so the account is never deleted over a site that was not.
 */
export async function deleteSoloSites(
  db: ReturnType<typeof getDb>,
  env: Pick<Env, "COLLABORATION" | "SESSION_SECRET">,
  userId: number,
): Promise<number[] | null> {
  const own = await db.select({ id: projects.id }).from(projects).where(eq(projects.user_id, userId));
  const gone: number[] = [];
  // One answer that the account is suspended ends the deletion, even if it is
  // restored a moment later: sites may be left, and the account must keep them.
  let stopped = false;
  for (const { id } of own) {
    stopped = await isSuspended(db, userId);
    if (stopped) break;
    await detachCourseChildren(db, env, id);
    await evictMembers(env, await deleteProjectCascade(db, id));
    // At once, so that a later failure leaves no deleted site without it.
    await notifyProjectDeleted(env, id);
    gone.push(id);
  }
  return stopped || (await isSuspended(db, userId)) ? null : gone;
}
