/**
 * Who may create courses, and who may run one.
 *
 * Creating a course is a property of the person: `users.course_access`,
 * granted from the backend. Running a course depends on the person's standing
 * on that course. The tests pin:
 *
 *   - Closed is the state a row arrives in, and no caller means no access.
 *   - Staff run their course without the flag.
 *   - A convenor runs their course only while they may still create courses.
 *   - A collaborator, or no standing, never runs a course.
 *   - Every refusal is a bare 403.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect } from "vitest";
import {
  mayCreateCourses,
  requireCourseCreation,
  mayRunCourse,
  requireCourseRunning,
} from "~/lib/course-gate.server";

type UserFlag = { course_access: boolean };
const granted = { course_access: true } as UserFlag;
const ungranted = { course_access: false } as UserFlag;

async function refusal(fn: () => void): Promise<Response> {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(Response);
  return thrown as Response;
}

describe("mayCreateCourses", () => {
  it("admits a person the flag was granted to", () => {
    expect(mayCreateCourses(granted)).toBe(true);
  });

  it("refuses a person it was not", () => {
    expect(mayCreateCourses(ungranted)).toBe(false);
  });

  it("refuses when there is no user at all", () => {
    expect(mayCreateCourses(null)).toBe(false);
    expect(mayCreateCourses(undefined)).toBe(false);
  });

  it("refuses anything that is not the boolean true", () => {
    for (const value of [1, "1", "true", {}, []] as unknown[]) {
      expect(mayCreateCourses({ course_access: value } as unknown as UserFlag)).toBe(false);
    }
  });
});

describe("requireCourseCreation", () => {
  it("returns quietly for a person with access", () => {
    expect(() => requireCourseCreation(granted)).not.toThrow();
  });

  it("throws a bare 403 for anyone else", async () => {
    for (const user of [ungranted, null, undefined]) {
      const response = await refusal(() => requireCourseCreation(user));
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("Forbidden");
    }
  });
});

describe("mayRunCourse", () => {
  it("lets an instructor run the course without the flag", () => {
    expect(mayRunCourse(ungranted, "instructor")).toBe(true);
  });

  it("lets a convenor run it only while they may create courses", () => {
    expect(mayRunCourse(granted, "convenor")).toBe(true);
    expect(mayRunCourse(ungranted, "convenor")).toBe(false);
  });

  it("never lets a collaborator, or no standing, run it", () => {
    for (const user of [granted, ungranted]) {
      expect(mayRunCourse(user, "collaborator")).toBe(false);
      expect(mayRunCourse(user, null)).toBe(false);
    }
  });
});

describe("requireCourseRunning", () => {
  it("returns quietly for staff and for a convenor with access", () => {
    expect(() => requireCourseRunning(ungranted, "instructor")).not.toThrow();
    expect(() => requireCourseRunning(granted, "convenor")).not.toThrow();
  });

  it("throws a bare 403 otherwise", async () => {
    const cases: Array<[UserFlag | null | undefined, "convenor" | "instructor" | "collaborator" | null]> = [
      [ungranted, "convenor"],
      [granted, "collaborator"],
      [granted, null],
      [null, "instructor"],
      [undefined, "convenor"],
    ];
    for (const [user, role] of cases) {
      const response = await refusal(() => requireCourseRunning(user, role));
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("Forbidden");
    }
  });
});
