/**
 * A message that outlives the page it was raised on.
 *
 * A person who loses a site they have open is sent to the dashboard, or on from
 * it when they have no other site, by a full page load, which takes with it anything shown before. The message's key is
 * left in the tab's session storage, and the next page takes it once.
 *
 * It is dropped after a minute, so that one a page never took is not shown much
 * later.
 *
 * @version v1.6.0-beta
 */

const STORAGE_KEY = "carried_message";
const VALID_MS = 60_000;

export type CarriedKey = "project_deleted_ws_toast" | "removed_from_project_ws_toast";
const KEYS: readonly string[] = ["project_deleted_ws_toast", "removed_from_project_ws_toast"] satisfies CarriedKey[];

export function carryMessage(key: CarriedKey): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ key, at: Date.now() }));
  } catch { /* storage is refused: the page opens without the message */ }
}

/** The message left by the page before this one, once. */
export function takeCarriedMessage(): CarriedKey | null {
  try {
    const held = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    sessionStorage.removeItem(STORAGE_KEY);
    const age = Date.now() - held?.at;
    return KEYS.includes(held?.key) && age >= 0 && age < VALID_MS ? held.key : null;
  } catch {
    return null;
  }
}
