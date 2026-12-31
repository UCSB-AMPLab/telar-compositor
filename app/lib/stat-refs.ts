/**
 * This module names what the permanent counts count.
 *
 * `stat_days` and `stat_events` hold references in place of ids so that a
 * deletion can replace one with a random value: the totals stay correct and
 * nothing connects them to the person or the site any more. The app and the
 * workers both write these tables, so the module imports from neither.
 *
 * @version v1.6.0-beta
 */

export const personRef = (userId: number): string => `u${userId}`;
export const siteRef = (projectId: number): string => `s${projectId}`;
/** The reference that replaces one whose person or site was deleted. */
export const randomRef = (): string => `x${crypto.randomUUID()}`;

/** The UTC day of an ISO timestamp, as YYYY-MM-DD. */
export const statDay = (iso: string): string => iso.slice(0, 10);

/** What a `stat_events` row records. */
export type StatKind =
  | "person_joined"
  | "person_deleted"
  | "site_created"
  | "site_deleted"
  | "course_created"
  | "course_deleted"
  | "site_enrolled"
  | "site_left_course"
  | "access_given"
  | "access_removed";
