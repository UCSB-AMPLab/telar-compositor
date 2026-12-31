/**
 * An import that fails part-way deletes the site it had begun, tells the site's
 * collaboration object once the row is gone, and fails with its own error.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asD1, createMemoryD1, type MemoryD1 } from "./helpers/d1-memory";

vi.mock("~/lib/github.server", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getDefaultBranchHead: vi.fn(async () => ({ name: "main", oid: "import-head" })),
  getRepoTree: vi.fn(async () => ({
    tree: [{ path: "_config.yml", type: "blob", sha: "c", mode: "100644" }], truncated: false,
  })),
  getFileContent: vi.fn(),
  getFileAtRef: vi.fn(),
  getSubtreeOids: vi.fn(async () => ({ ok: true, at: () => ({ kind: "absent" }) })),
}));

import { getFileAtRef, getFileContent } from "~/lib/github.server";
import { importRepo } from "~/lib/import.server";
import { strictReadsFromFileContent } from "./helpers/strict-sheet-read";

const CONFIG = 'title: "Site"\ntelar:\n  version: "1.0.0"\n';
let memory: MemoryD1;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  memory = createMemoryD1();
  memory.raw.exec(
    "INSERT INTO users (id, github_id, github_login, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at) " +
      "VALUES (1, 1, 'u', 'e', 'e', '2099-01-01', '2099-01-01')",
  );
  vi.mocked(getFileContent).mockImplementation(async (_t, _o, _r, path) => (path === "_config.yml" ? CONFIG : null));
  vi.mocked(getFileAtRef).mockImplementation(
    strictReadsFromFileContent(vi.mocked(getFileContent), async () => ({ status: "absent" })) as never,
  );
});

afterEach(() => {
  memory.close();
  vi.mocked(console.warn).mockRestore();
});

const siteRows = () => (memory.raw.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n;

function runImport(answer: () => Response) {
  const told: string[] = [];
  const COLLABORATION = {
    idFromName: (name: string) => name,
    get: (id: unknown) => ({
      fetch: async (request: Request) => {
        told.push(`${String(id)} ${new URL(request.url).pathname} rows=${siteRows()}`);
        return answer();
      },
    }),
  };
  const env = {
    DB: asD1(memory), ENCRYPTION_KEY: "a".repeat(64), SESSION_SECRET: "test-secret", COLLABORATION,
  } as unknown as Env;
  return { told, result: importRepo({ token: "t", installationId: 1, repoFullName: "owner/repo", userId: 1, env }) };
}

const failConfigInsert = () => memory.raw.exec(
  "CREATE TRIGGER refuse_config BEFORE INSERT ON project_config BEGIN SELECT RAISE(ABORT, 'the config was refused'); END",
);

/** The message of an error and of everything that caused it. */
const messages = (err: unknown): string => (err instanceof Error ? `${err.message} ${messages(err.cause)}` : "");

describe("an import that fails part-way", () => {
  it.each([
    ["accepts the notice", () => new Response(null, { status: 200 }), 1],
    ["refuses the notice", () => new Response(null, { status: 503 }), 2],
    ["cannot be reached", () => { throw new Error("object unavailable"); }, 2],
  ] as Array<[string, () => Response, number]>)(
    "tells the object after its deletes, and fails with its own error, when the object %s",
    async (_label, answer, attempts) => {
      failConfigInsert();
      const { told, result } = runImport(answer);

      const err = await result.then(() => null, (thrown: unknown) => thrown);

      expect(messages(err)).toContain("the config was refused");
      expect(told).toEqual(Array.from({ length: attempts }, () => "1 /notify-deleted rows=0"));
    },
  );

  it("sends no notice when the import succeeds", async () => {
    const { told, result } = runImport(() => new Response(null, { status: 200 }));
    expect((await result).valid).toBe(true);
    expect(told).toEqual([]);
  });
});
