import type { FocusManager } from "../core/interaction-focus.ts";

// A press on an unfocusable row of a roving collection selects it, and a following
// publication makes that row the collection's only newly focusable item. The press is
// remembered for a few publications (the selection's render may not be the first one) so
// keyboard focus lands where the user clicked; a resolved or newer press replaces it.
const PUBLICATIONS = 3;
const pending = new WeakMap<
  FocusManager,
  { readonly ancestry: readonly bigint[]; readonly focusAtPress: bigint | null; remaining: number }
>();

/** Remember the pressed node and its ancestors as published when the press happened. */
export function rememberPointerFocus(focus: FocusManager, ancestry: readonly bigint[]): void {
  pending.set(focus, {
    ancestry,
    focusAtPress: focus.state.focusedNodeId,
    remaining: PUBLICATIONS,
  });
}

export function forgetPointerFocus(focus: FocusManager): void {
  pending.delete(focus);
}

/**
 * Read the remembered press for one publication, retiring it after its last chance. Any focus
 * change since the press (a newer click, Tab, a dialog) supersedes it.
 */
export function pendingPointerFocus(
  focus: FocusManager,
  focusBeforePublication: bigint | null,
): readonly bigint[] | undefined {
  const entry = pending.get(focus);
  if (entry === undefined) return undefined;
  if (entry.focusAtPress !== focusBeforePublication) {
    pending.delete(focus);
    return undefined;
  }
  entry.remaining -= 1;
  if (entry.remaining <= 0) pending.delete(focus);
  return entry.ancestry;
}
