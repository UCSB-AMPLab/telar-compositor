/**
 * refuse-locked-edits — keeps an editor whose document has not arrived from
 * taking any local change.
 *
 * `EditorState.readOnly` stops typing but not a transaction dispatched by a
 * command: a shortcut, the toolbar, a paste converted after the paste event
 * returned, a dialog's confirm. While the document is awaited this filter drops
 * every such transaction, and lets through the changes the Y.Text binding
 * applies from other clients. A publish makes the editor read-only and does not
 * bring the filter in: what a command writes then is held, and kept.
 *
 * @version v1.5.8-beta
 */

import { EditorState, Facet, type Extension } from "@codemirror/state";
import { ySyncFacet } from "y-codemirror.next";

/** Whether the editor waits for the document its text is written to. */
export const awaitsDocument = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });

/** What an editor's lock compartment holds. */
export function editorLock(readOnly: boolean, awaiting: boolean): Extension {
  return [EditorState.readOnly.of(readOnly), awaitsDocument.of(awaiting)];
}

// The binding marks the changes it applies with an annotation whose value is
// its own configuration; the annotation's type is not exported, so the
// transaction's annotations are searched for that value.
type Annotated = { annotations: readonly { value: unknown }[] };

export const refuseLockedEdits = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.startState.facet(awaitsDocument)) return tr;
  const binding = tr.startState.facet(ySyncFacet);
  return binding && (tr as unknown as Annotated).annotations.some((a) => a.value === binding) ? tr : [];
});
