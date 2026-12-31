/**
 * The permanent counts through the real collaboration object, on real D1: an
 * edit adds to the day, and a database that refuses the counts still takes the
 * edit and the save, and takes the counts once it accepts them again.
 *
 * @version v1.6.0-beta
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";

import { signInternalMarker } from "../../workers/auth";
import {
  MESSAGE_SYNC, drainAcceptanceFrames, openSocket, seedProject, stubFor, type Fixture, type Socket,
} from "./helpers/collaboration-client";

const touched = new Set<DurableObjectStub>();

afterEach(async () => {
  await env.DB.exec("DROP TRIGGER IF EXISTS refuse_counts");
  for (const stub of touched) {
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAlarm();
      for (const ws of state.getWebSockets()) {
        try { ws.close(1000, "test over"); } catch { /* already closed */ }
      }
    });
  }
  touched.clear();
  vi.restoreAllMocks();
});

/** A client that types into the site's first story, one character a call. */
async function editor(fixture: Fixture): Promise<{ socket: Socket; type: (text: string) => void }> {
  const socket = await openSocket(fixture, "new");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, await drainAcceptanceFrames(socket));
  return {
    socket,
    type(text) {
      const before = Y.encodeStateVector(doc);
      (doc.getArray<Y.Map<unknown>>("stories").get(0).get("title") as Y.Text).insert(0, text);
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc, before));
      socket.ws.send(encoding.toUint8Array(encoder));
    },
  };
}

async function save(fixture: Fixture): Promise<number> {
  const { sigHex, timestamp } = await signInternalMarker(fixture.projectId, "test-session-secret", "snapshot");
  const response = await stubFor(fixture.projectId).fetch(new Request("https://internal/snapshot", {
    method: "POST",
    headers: {
      "X-Internal-Auth": sigHex,
      "X-Internal-Timestamp": String(timestamp),
      "X-Internal-Project": String(fixture.projectId),
    },
  }));
  await response.text();
  return response.status;
}

const counts = async (fixture: Fixture) =>
  (await env.DB.prepare("SELECT person_ref, items_edited, items_added FROM stat_days WHERE site_ref = ?")
    .bind(`s${fixture.projectId}`).all()).results;
const title = async (fixture: Fixture) =>
  (await env.DB.prepare("SELECT title FROM stories WHERE project_id = ?").bind(fixture.projectId).first<{ title: string }>())!.title;

describe("the permanent counts in the running object", () => {
  it("counts an edited story once, and the save adds nothing to it", async () => {
    const fixture = await seedProject("statistics-count");
    touched.add(stubFor(fixture.projectId));
    const { type } = await editor(fixture);
    type("a");
    type("b");
    const once = [{ person_ref: `u${fixture.userId}`, items_edited: 1, items_added: 0 }];
    await vi.waitFor(async () => expect(await counts(fixture)).toEqual(once), { timeout: 5000 });
    expect(await save(fixture)).toBe(200);
    expect(await title(fixture)).toBe(`ba${fixture.storyTitle}`);
    expect(await counts(fixture)).toEqual(once);
  }, 20_000);

  it("takes the edit and the save while the counts are refused, and the counts afterwards", async () => {
    const fixture = await seedProject("statistics-refused");
    touched.add(stubFor(fixture.projectId));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { type } = await editor(fixture);
    await env.DB.exec("CREATE TRIGGER refuse_counts BEFORE INSERT ON stat_days BEGIN SELECT RAISE(ABORT, 'refused'); END");
    type("a");
    await vi.waitFor(() => expect(logged).toHaveBeenCalled(), { timeout: 5000 });
    expect(await save(fixture)).toBe(200);
    expect(await title(fixture)).toBe(`a${fixture.storyTitle}`);
    expect(await counts(fixture)).toEqual([]);

    await env.DB.exec("DROP TRIGGER refuse_counts");
    expect(await save(fixture)).toBe(200);
    await vi.waitFor(async () => expect(await counts(fixture))
      .toEqual([{ person_ref: `u${fixture.userId}`, items_edited: 1, items_added: 0 }]), { timeout: 5000 });
  }, 20_000);

  it("answers saves and takes edits while a batch of counts is still out", async () => {
    const fixture = await seedProject("statistics-slow");
    const stub = stubFor(fixture.projectId);
    touched.add(stub);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { type } = await editor(fixture);
    // The first batch of counts fails and the second waits on the object's own
    // timer, as a slow answer from the database would.
    const slow = { batches: 0, open: false };
    await runInDurableObject(stub, (instance) => {
      const object = instance as unknown as { env: Env };
      const real = object.env.DB;
      const sqls = new WeakMap<object, string>();
      object.env = { ...object.env, DB: {
        prepare(sql: string) {
          const statement = real.prepare(sql);
          return new Proxy(statement, { get: (target, key) => {
            if (key === "bind") return (...args: unknown[]) => { const b = target.bind(...args); sqls.set(b, sql); return b; };
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          } });
        },
        async batch(statements: D1PreparedStatement[]) {
          if (statements.some((s) => /stat_days/.test(sqls.get(s) ?? ""))) {
            slow.batches += 1;
            if (slow.batches === 1) throw new Error("refused");
            while (!slow.open) await new Promise((resolve) => setTimeout(resolve, 20));
          }
          return real.batch(statements);
        },
      } as unknown as D1Database };
    });
    type("a");
    await vi.waitFor(() => expect(slow.batches).toBe(1), { timeout: 5000 });
    expect(await save(fixture)).toBe(200);
    await vi.waitFor(() => expect(slow.batches).toBe(2), { timeout: 5000 });
    expect(await save(fixture)).toBe(200);
    type("b");
    await vi.waitFor(async () => {
      expect(await save(fixture)).toBe(200);
      expect(await title(fixture)).toBe(`ba${fixture.storyTitle}`);
    }, { timeout: 5000 });
    expect(slow.batches).toBe(2);
    expect(await counts(fixture)).toEqual([]);
    slow.open = true;
    await vi.waitFor(async () => expect(await counts(fixture))
      .toEqual([{ person_ref: `u${fixture.userId}`, items_edited: 1, items_added: 0 }]), { timeout: 5000 });
  }, 30_000);
});
