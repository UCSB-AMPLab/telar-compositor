/**
 * The notice a deleted project's collaboration object is sent is tried once
 * more when it is not accepted, and never throws.
 *
 * @version v1.6.0-beta
 */

import { describe, expect, it } from "vitest";

import { notifyProjectDeleted } from "~/lib/course-membership.server";
import type { CourseMembershipEnv } from "~/lib/course-membership.server";

/** An environment whose object answers each attempt in turn: a status, or a throw. */
function answering(...answers: Array<number | "throws">) {
  const seen: string[] = [];
  const env = {
    SESSION_SECRET: "test-secret",
    COLLABORATION: {
      idFromName: (name: string) => name,
      get: (id: unknown) => ({
        fetch: async (request: Request) => {
          seen.push(`${String(id)} ${request.method} ${request.url}`);
          const answer = answers[seen.length - 1];
          if (answer === undefined) throw new Error("one attempt too many");
          if (answer === "throws") throw new Error("object unavailable");
          return new Response(null, { status: answer });
        },
      }),
    },
  } as unknown as CourseMembershipEnv;
  return { env, seen };
}

const NOTICE = "7 POST https://internal/notify-deleted";

describe("notifyProjectDeleted", () => {
  it("sends one notice when it is accepted", async () => {
    const { env, seen } = answering(200);
    expect(await notifyProjectDeleted(env, 7)).toBe(true);
    expect(seen).toEqual([NOTICE]);
  });

  it.each([[503], ["throws"]] as const)("sends it once more when the first attempt answers %s", async (first) => {
    const { env, seen } = answering(first, 200);
    expect(await notifyProjectDeleted(env, 7)).toBe(true);
    expect(seen).toEqual([NOTICE, NOTICE]);
  });

  it.each([[503], ["throws"]] as const)("gives up after two attempts, without throwing, when both answer %s", async (each) => {
    const { env, seen } = answering(each, each);
    expect(await notifyProjectDeleted(env, 7)).toBe(false);
    expect(seen).toEqual([NOTICE, NOTICE]);
  });
});
