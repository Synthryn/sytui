import type { FocusManager } from "../core/interaction-focus.ts";

// Pressing an unfocusable row of a roving collection selects it, and a later publication makes that
// row the collection's only newly focusable item. The press is remembered for a few publications so
// keyboard focus lands where the user clicked.
const PUBLICATIONS = 3;
const pending = new WeakMap<
  FocusManager,
  { readonly ancestry: readonly bigint[]; readonly focusAtPress: bigint | null; remaining: number }
>();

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

/** Any focus change since the press (a newer click, Tab, a dialog) supersedes it. */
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
