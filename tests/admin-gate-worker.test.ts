/**
 * The Worker's own `fetch` puts the administrator gate in front of React
 * Router. What the gate answers is in `admin-gate.test.ts`; this holds only
 * that every request goes through it.
 *
 * @version v1.6.0-beta
 */

import { expect, it, vi } from "vitest";

// The mode a deployed Worker has. In any other, an answer carries the stack of its error.
vi.hoisted(() => vi.stubEnv("MODE", "production"));
// The fields a build may leave out are named: a mock refuses to be asked for one it lacks.
vi.mock("virtual:react-router/server-build", async () => ({
  basename: undefined,
  allowedActionOrigins: undefined,
  unstable_getCriticalCss: undefined,
  ...(await (await import("./helpers/app-build")).appBuild()),
}));
vi.mock("../workers/collaboration", () => ({ ProjectCollaborationDO: class {} }));
vi.mock("../workers/load-counter", () => ({ LoadCounter: class {} }));

import worker from "../workers/app";

it("the Worker answers /admin, its data and its manifest entry as it answers an address that does not exist", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const ask = async (address: string, word: string) => {
    const request = new Request(`https://compositor.test${address.replace("*", word)}`);
    const env = { SESSION_SECRET: "test-session-secret", ENVIRONMENT: "development" };
    const res = await worker.fetch(request as never, env as never, { waitUntil() {} } as never);
    // The area's manifest answer is never kept, and an unknown address's may be.
    const headers = [...res.headers].filter(([name]) => !address.startsWith("/__manifest") || name !== "cache-control");
    return { status: res.status, headers, body: (await res.text()).replaceAll(word, "<asked>") };
  };
  for (const address of ["/*", "/*/people", "/*/load.json", "/*.data", "/__manifest?version=v&paths=%2F*"]) {
    expect({ address, ...(await ask(address, "admin")) }).toEqual({ address, ...(await ask(address, "nimda")) });
  }
}, 60_000);
