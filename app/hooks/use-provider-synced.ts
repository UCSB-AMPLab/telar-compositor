/**
 * Where the collaboration provider stands on delivering the document's state:
 * `"synced"` once it has received it at least once, `"waiting"` while it may
 * still arrive, and `"gave-up"` when the connection is offline or `giveUpMs`
 * has passed without it. Until it syncs the shared arrays are empty, and empty
 * means "not loaded yet" rather than "has none", so a list that can be empty
 * asks this before it says so. A provider that syncs after giving up moves to
 * `"synced"`.
 *
 * "Synced" is remembered for the provider: a dropped connection does not
 * clear it, so a page opened after the drop reports the document as held. A
 * replaced provider starts again.
 *
 * A null provider (no collaboration in this render) counts as synced: the
 * caller is then reading loader data, which is complete.
 *
 * @version v1.5.8-beta
 */

import { useEffect, useState } from "react";
import type { WebsocketProvider } from "y-websocket";

const syncedOnce = new WeakSet<object>();

/** Records that this provider's document has synced; a disconnect does not undo it. */
export function markProviderSynced(provider: object): void {
  syncedOnce.add(provider);
}

/** Whether this provider's document has synced at least once. A new provider starts again. */
export function hasProviderSynced(provider: { synced: boolean }): boolean {
  return provider.synced || syncedOnce.has(provider);
}

export type ProviderSyncState = "synced" | "waiting" | "gave-up";

export function useProviderSynced(
  provider: WebsocketProvider | null,
  { giveUpMs, offline = false }: { giveUpMs: number; offline?: boolean },
): ProviderSyncState {
  // The state belongs to the provider it was recorded for: the first render
  // under a replacement provider starts again, not from the previous one's.
  const startOf = (p: WebsocketProvider | null) => ({ provider: p, synced: p === null || hasProviderSynced(p), timedOut: false });
  const [state, setState] = useState(() => startOf(provider));
  const { synced, timedOut } = state.provider === provider ? state : startOf(provider);
  const setSynced = (value: boolean) => setState((prev) => ({ ...(prev.provider === provider ? prev : startOf(provider)), synced: value }));
  const setTimedOut = (value: boolean) => setState((prev) => ({ ...(prev.provider === provider ? prev : startOf(provider)), timedOut: value }));

  useEffect(() => {
    if (!provider) return;
    // The render already derives where a provider starts, so state is written
    // only where it disagrees: an unconditional write here would render again
    // for every new provider object, and never settle if each render makes one.
    if (timedOut) setTimedOut(false);
    // Once synced, nothing is left to wait for.
    if (hasProviderSynced(provider)) {
      if (!synced) setSynced(true);
      return;
    }
    const onSync = (isSynced: boolean) => {
      if (isSynced) {
        markProviderSynced(provider);
        setSynced(true);
      }
    };
    provider.on("sync", onSync);
    const timer = setTimeout(() => setTimedOut(true), giveUpMs);
    return () => {
      provider.off("sync", onSync);
      clearTimeout(timer);
    };
  }, [provider, giveUpMs]);

  if (synced) return "synced";
  return offline || timedOut ? "gave-up" : "waiting";
}
