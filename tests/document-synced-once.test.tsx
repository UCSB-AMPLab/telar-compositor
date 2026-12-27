// @vitest-environment jsdom
/**
 * A document that has synced stays loaded for the page that follows.
 *
 * The provider is created once for a project and outlives the pages mounted
 * under it. y-websocket sets `synced` to false when the socket drops, so a
 * page mounted after the drop would otherwise start from "not synced" and lock
 * its controls, with an empty list or not, though the document is held. "This
 * document has synced" is kept for the provider that carries it, never cleared
 * by a disconnect, and starts again when the provider is replaced (another
 * site, a restore, a rebuilt document).
 *
 * This runs the real CollaborationProvider over a fake socket provider and
 * mounts a probe that reads `useAwaitingDocument` and `useDocumentSource` with
 * an empty list, as an empty story or an empty site would give.
 *
 * @version v1.5.8-beta
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { EventEmitter } from "node:events";

const providers = vi.hoisted(() => [] as Array<EventEmitter & { synced: boolean }>);

vi.mock("y-websocket", () => ({
  WebsocketProvider: vi.fn(function () {
    const provider = new EventEmitter() as EventEmitter & Record<string, unknown>;
    provider.synced = false;
    provider.messageHandlers = [];
    provider.awareness = {
      clientID: 1, meta: new Map(), states: new Map(), getLocalState: () => null,
      setLocalStateField: () => {}, getStates: () => new Map(), on: () => {}, off: () => {},
    };
    provider.connect = () => {};
    provider.disconnect = () => {};
    provider.destroy = () => {};
    providers.push(provider as unknown as EventEmitter & { synced: boolean });
    return provider;
  }),
}));

import { CollaborationProvider, useCollaborationContext } from "~/hooks/use-collaboration";
import { useAwaitingDocument, useDocumentSource } from "~/hooks/use-document-source";

// Every render's answer with the provider it was asked under.
const renders: Array<{ provider: unknown; awaiting: boolean }> = [];
let awaiting: boolean | null = null;
let source: { useYjs: boolean; awaitingDoc: boolean } | null = null;

function Probe() {
  const { ydoc, provider, connectionStatus } = useCollaborationContext();
  awaiting = useAwaitingDocument();
  renders.push({ provider, awaiting });
  source = useDocumentSource({ provider, connectionStatus, ydoc, ops: {}, list: [] });
  return null;
}

function Page({ projectId, pageKey, probe = true }: { projectId: number; pageKey: string; probe?: boolean }) {
  return (
    <CollaborationProvider projectId={projectId} userGithubId={1} userName="a" presenceColor="#abc">
      {probe && <Probe key={pageKey} />}
    </CollaborationProvider>
  );
}

const current = () => providers[providers.length - 1];

afterEach(() => {
  cleanup();
  providers.length = 0;
  renders.length = 0;
  awaiting = null;
  source = null;
});

describe("the document's first sync, remembered for its provider", () => {
  it("is not lost to a dropped connection when another page mounts with an empty list", async () => {
    const view = render(<Page projectId={1} pageKey="first" />);
    await act(async () => {});
    expect(awaiting).toBe(true);
    expect(source).toEqual({ useYjs: false, awaitingDoc: true });

    act(() => {
      current().synced = true;
      current().emit("sync", true);
    });
    expect(awaiting).toBe(false);

    // The socket drops; y-websocket reports the document as not synced.
    act(() => {
      current().synced = false;
      current().emit("status", { status: "disconnected" });
    });

    // Another page mounts under the same provider, with an empty list.
    view.rerender(<Page projectId={1} pageKey="second" />);
    await act(async () => {});
    expect(providers).toHaveLength(1);
    expect(awaiting).toBe(false);
    expect(source).toEqual({ useYjs: true, awaitingDoc: false });
  });

  it("is recorded for the provider even when no page is mounted to hear the sync", async () => {
    const view = render(<Page projectId={1} pageKey="first" probe={false} />);
    await act(async () => {});
    act(() => {
      current().synced = true;
      current().emit("sync", true);
      current().synced = false;
    });

    view.rerender(<Page projectId={1} pageKey="later" />);
    await act(async () => {});
    expect(awaiting).toBe(false);
  });

  it("starts again when the document is replaced, and waits for the new one to sync", async () => {
    const view = render(<Page projectId={1} pageKey="first" />);
    await act(async () => {});
    act(() => {
      current().synced = true;
      current().emit("sync", true);
    });
    expect(awaiting).toBe(false);

    const first = current();
    renders.length = 0;
    view.rerender(<Page projectId={2} pageKey="first" />);
    await act(async () => {});
    expect(providers).toHaveLength(2);
    expect(awaiting).toBe(true);
    // No render under the replacement provider ever reports the document held.
    const underNew = renders.filter((r) => r.provider !== first);
    expect(underNew.length).toBeGreaterThan(0);
    expect(underNew.every((r) => r.awaiting)).toBe(true);
    expect(source).toEqual({ useYjs: false, awaitingDoc: true });

    act(() => {
      current().synced = true;
      current().emit("sync", true);
    });
    expect(awaiting).toBe(false);
  });

  it("is not set by a provider that has not synced", async () => {
    const view = render(<Page projectId={1} pageKey="first" />);
    await act(async () => {});
    act(() => {
      current().emit("status", { status: "disconnected" });
    });
    view.rerender(<Page projectId={1} pageKey="second" />);
    await act(async () => {});
    expect(awaiting).toBe(true);
  });
});
