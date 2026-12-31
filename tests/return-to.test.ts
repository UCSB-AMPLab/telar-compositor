/**
 * Where a person may be sent after signing in: a path on this site and nothing
 * a browser would read as another one, at both places that decide it.
 *
 * @version v1.6.0-beta
 */

import { describe, expect, it } from "vitest";
import { safeReturnTo } from "~/lib/return-to";
import { createStateCookieStorage } from "~/lib/session.server";
import { action } from "~/routes/_auth.signin";

const REFUSED: Record<string, unknown> = {
  "another site": "https://evil.example/",
  "a script": "javascript:alert(1)",
  "no leading slash": "evil.example",
  "two slashes": "//evil.example",
  "two slashes further on": "/a//evil.example",
  "two slashes behind a dot segment": "/.//evil.example",
  "a backslash": "/\\evil.example",
  "two backslashes": "\\\\evil.example",
  "a backslash further on": "/a/..\\\\evil.example",
  "a tab": "/\t/evil.example",
  "a line break": "/\n/evil.example",
  "a carriage return": "/\r\n/evil.example",
  "a null": "/\u0000/evil.example",
  "a delete character": "/\u007f",
  "a space first": " //evil.example",
  "an encoded backslash": "/%5Cevil.example",
  "an encoded slash": "/%2Fevil.example",
  "an encoded slash in lower case": "/%2fevil.example",
  "an encoded tab": "/%09/evil.example",
  "an encoded line break": "/%0d%0aLocation:x",
  "a broken encoding": "/%zz",
  nothing: "",
  "null": null,
  "a missing value": undefined,
  "a number": 7,
};

const env = { SESSION_SECRET: "s", GITHUB_CLIENT_ID: "id", GITHUB_CALLBACK_URL: "https://compositor.test/auth/callback" };

/** What sign-in keeps for the callback, for a destination in its address. */
async function kept(returnTo: string): Promise<unknown> {
  const request = new Request(`https://compositor.test/signin?returnTo=${encodeURIComponent(returnTo)}`, { method: "POST" });
  const res = await action({ request, params: {}, context: { cloudflare: { env } } } as never);
  const session = await createStateCookieStorage("s").getSession(res.headers.get("Set-Cookie")!.split(";")[0]);
  return session.get("returnTo");
}

describe("the destination after sign-in", () => {
  for (const [what, value] of Object.entries(REFUSED)) {
    it(`refuses ${what}`, () => expect(safeReturnTo(value)).toBeNull());
  }

  it("accepts a path on this site, as it was given", () => {
    for (const path of ["/", "/r/showcase/x", "/r/load", "/invite/abc-1", "/objects?a=b&c=%20d#e"]) {
      expect(safeReturnTo(path)).toBe(path);
    }
  });

  it("encodes a path that could not be sent as a header", () => {
    expect(safeReturnTo("/página")).toBe("/p%C3%A1gina");
  });

  it("is checked when sign-in starts", async () => {
    expect(await kept("/r/showcase/x")).toBe("/r/showcase/x");
    for (const value of Object.values(REFUSED)) {
      if (typeof value === "string") expect({ value, kept: await kept(value) }).toEqual({ value, kept: undefined });
    }
  });
});
