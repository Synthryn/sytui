import { createContext } from "react";
import type { Key } from "react-stately";
import type { DirectKeyEvent } from "../../../direct-event-types.ts";

/**
 * Virtual focus: native focus stays in a text input (a combo box's, an autocomplete's) while its
 * collection has a focused key. The owner of the input provides this around the collection; the
 * collection's items are then never natively focused, publish an `id` the input can name in
 * `aria-activedescendant`, and take their keys from the input.
 */
export interface VirtualFocus {
  /** The focused item's id is `virtualItemId(idPrefix, key)`. */
  readonly idPrefix: string;
  /** The collection registers its key handler (arrows and paging) here; the input forwards keys to it. */
  readonly keys: { current: ((event: DirectKeyEvent) => void) | null };
  /** The collection registers here how to drop its focused key (the caret moved, the text changed). */
  readonly clear: { current: (() => void) | null };
  /** The focused item registers here what Enter does to it (select, or run its action). */
  readonly press: { current: (() => void) | null };
  /** The collection focuses its first enabled item whenever it has none (on mount and after the input changes). */
  readonly focusFirst: boolean;
  /** The collection reports the id of its focused item (null for none) for the input's `aria-activedescendant`. */
  readonly setActiveId: (id: string | null) => void;
}

export const VirtualFocusContext = createContext<VirtualFocus | null>(null);

/** The element id of item `key` in a collection with virtual focus. */
export function virtualItemId(idPrefix: string, key: Key): string {
  return `${idPrefix}-${String(key)}`;
}

/** A virtual focus for a collection whose items are named `idPrefix-<key>`; `setActiveId` hears which one is focused. */
export function createVirtualFocus(
  idPrefix: string,
  setActiveId: (id: string | null) => void = () => undefined,
  focusFirst = false,
): VirtualFocus {
  return {
    idPrefix,
    keys: { current: null },
    clear: { current: null },
    press: { current: null },
    focusFirst,
    setActiveId,
  };
}

/** Put `value` in a shared slot; the returned cleanup empties the slot unless a later holder replaced it. */
export function holdSlot<Value>(slot: { current: Value | null }, value: Value): () => void {
  slot.current = value;
  return () => {
    if (slot.current === value) slot.current = null;
  };
}
