/**
 * This file decides who may create courses and who may run one.
 *
 * The two are separate questions. Creating a course is a property of the
 * PERSON, carried on `users.course_access` and given by an
 * administrator. Running a course is a property of the person's standing
 * on THAT course: staff who joined with a staff code hold an `instructor`
 * membership row and may open the course, issue class codes, and remove sites
 * without holding the flag. The flag never travels with a staff code, so a
 * staff code gives one course and nothing else.
 *
 * A convenor runs their course only while they may still create courses. An
 * owner whose access was removed keeps the row but not the screens, for the
 * same reason a new course is refused to them.
 *
 * Closed is the default state: the column defaults to 0, so every existing user
 * and every new sign-up arrives without access, and a deploy that grants
 * nothing opens nothing. No caller means no access, for the same reason.
 *
 * Refusals are a bare 403. A caller reaching a course action without standing
 * has either forged the request or kept a stale form open, and neither is owed
 * an explanation of what is missing.
 *
 * @version v1.6.0-beta
 */

import type { users } from "~/db/schema";

type CourseRole = "convenor" | "instructor" | "collaborator";
type CreatorFlag = Pick<typeof users.$inferSelect, "course_access"> | null | undefined;

/**
 * Whether this person may create courses.
 *
 * Takes the user row rather than the request: the answer is about them, not
 * about how they arrived, and every caller already holds it.
 */
export function mayCreateCourses(user: CreatorFlag): boolean {
  return user?.course_access === true;
}

/** Throw 403 unless this person may create courses. */
export function requireCourseCreation(user: CreatorFlag): void {
  if (!mayCreateCourses(user)) {
    throw new Response("Forbidden", { status: 403 });
  }
}

/**
 * Whether this person may run a course in which they hold `role`.
 *
 * An instructor may. A convenor may while they may still create courses.
 * A collaborator, or no standing at all (`null`), may not.
 */
export function mayRunCourse(user: CreatorFlag, role: CourseRole | null): boolean {
  if (!user) return false;
  if (role === "instructor") return true;
  if (role === "convenor") return mayCreateCourses(user);
  return false;
}

/** Throw 403 unless this person may run a course in which they hold `role`. */
export function requireCourseRunning(user: CreatorFlag, role: CourseRole | null): void {
  if (!mayRunCourse(user, role)) {
    throw new Response("Forbidden", { status: 403 });
  }
}

/**
 * Throw 403 when `kind` is a course and its owner may no longer run it, so
 * that someone whose instructor access was removed changes nobody's place in
 * it. An ordinary site needs its owner and nothing more.
 */
export function requireOwnerRunsCourse(user: CreatorFlag, kind: string): void {
  if (kind === "course") requireCourseRunning(user, "convenor");
}
