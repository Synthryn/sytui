import * as React from "react";
import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import type { Key, ListState } from "react-stately";
import { focusReveals, takeKeyRun } from "../../../direct-event-records.ts";
import type { DirectKeyEvent } from "../../../direct-event-types.ts";
import type { DirectHandle } from "../../../react/index.ts";
import { handOnMountFocus } from "../../../react/direct/public-instance.ts";
import type { KeyboardEvent, StateEvent } from "../events.ts";
import { useKeyboard } from "../keyboard.ts";
import { useEvent } from "../utils.ts";
import type { KeyboardDelegate } from "./keyboard-delegate.ts";
import { hasNonContiguousModifier, hasPrimaryModifier } from "./modifiers.ts";
import { useTypeSelect } from "./use-type-select.ts";
import { VirtualFocusContext, holdSlot, virtualItemId } from "./virtual-focus.ts";

/** The selection manager every collection state hook returns (`useListState().selectionManager`). */
export type CollectionSelectionManager = ListState<unknown>["selectionManager"];

export interface UseSelectableCollectionProps {
  selectionManager: CollectionSelectionManager;
  keyboardDelegate: KeyboardDelegate;
  /** The element the items are in: an item of it that takes the focus on mount scrolls nothing. */
  root?: { readonly current: DirectHandle | null };
  /** Focus an item when the collection mounts: its first or last, or the first selected one. */
  autoFocus?: boolean | "first" | "last" | undefined;
  /** Up at the first item goes to the last, and the reverse. */
  shouldFocusWrap?: boolean | undefined;
  /** Ctrl+A does nothing. */
  disallowSelectAll?: boolean | undefined;
  /** Moving focus replaces the selection. Default: `selectionBehavior === "replace"`. */
  selectOnFocus?: boolean | undefined;
  disallowTypeAhead?: boolean | undefined;
  /** What Escape does with a non-empty selection. Default `"clearSelection"`. */
  escapeKeyBehavior?: "clearSelection" | "none" | undefined;
  /**
   * The arrow keys the collection takes: `"vertical"` (default) Up/Down, `"horizontal"`
   * Left/Right, `"both"` all four (grids, tag groups). Others run on to the item and ancestors.
   */
  orientation?: "vertical" | "horizontal" | "both" | undefined;
  /** Left and Right swap in `"rtl"`. */
  direction?: "ltr" | "rtl" | undefined;
}

export interface SelectableCollectionResult {
  /** Spread on the collection's root element: key handling and focus-within tracking. */
  collectionProps: {
    onKeyDown?: (event: DirectKeyEvent) => void;
    onFocusWithin: (event: StateEvent) => void;
    onBlurWithin: (event: StateEvent) => void;
  };
  /**
   * The one item Tab reaches (`useSelectableItem({ isTabStop })`): the focused item, else the
   * first selected one, else the first. Null for an empty collection.
   */
  tabStopKey: Key | null;
}

interface KeyContext {
  manager: CollectionSelectionManager;
  delegate: KeyboardDelegate;
  shouldFocusWrap: boolean;
  selectOnFocus: boolean;
  disallowSelectAll: boolean;
  escapeKeyBehavior: "clearSelection" | "none";
  vertical: boolean;
  horizontal: boolean;
  direction: "ltr" | "rtl";
}

/** Moves focus to `key`: Shift extends the range, otherwise focus replaces the selection when it follows focus. */
function navigateTo(context: KeyContext, key: Key | null, event: KeyboardEvent): void {
  const { manager, selectOnFocus } = context;
  if (key === null) return;
  manager.setFocusedKey(key);
  if (event.modifiers.includes("shift") && manager.selectionMode === "multiple") {
    manager.extendSelection(key);
  } else if (selectOnFocus && !hasNonContiguousModifier(event.modifiers)) {
    manager.replaceSelection(key);
  }
}

interface Arrow {
  vertical: boolean;
  supported: boolean;
  step: (from: Key) => Key | null;
  /** Where a step off the end wraps to. */
  wrapTo: "first" | "last";
}

function arrowOf(key: string, delegate: KeyboardDelegate, direction: "ltr" | "rtl"): Arrow | null {
  const rtl = direction === "rtl";
  switch (key) {
    case "arrowdown":
      return {
        vertical: true,
        supported: delegate.getKeyBelow !== undefined,
        step: (from) => delegate.getKeyBelow?.(from) ?? null,
        wrapTo: "first",
      };
    case "arrowup":
      return {
        vertical: true,
        supported: delegate.getKeyAbove !== undefined,
        step: (from) => delegate.getKeyAbove?.(from) ?? null,
        wrapTo: "last",
      };
    case "arrowleft":
      return {
        vertical: false,
        supported: delegate.getKeyLeftOf !== undefined,
        step: (from) => delegate.getKeyLeftOf?.(from) ?? null,
        wrapTo: rtl ? "first" : "last",
      };
    case "arrowright":
      return {
        vertical: false,
        supported: delegate.getKeyRightOf !== undefined,
        step: (from) => delegate.getKeyRightOf?.(from) ?? null,
        wrapTo: rtl ? "last" : "first",
      };
    default:
      return null;
  }
}

function handleArrow(context: KeyContext, arrow: Arrow, event: KeyboardEvent): boolean {
  if (!arrow.supported || (arrow.vertical ? !context.vertical : !context.horizontal)) return false;
  event.preventDefault();
  let next: Key | null = null;
  for (let steps = takeKeyRun(event); steps > 0; steps -= 1) {
    const reached = arrowStep(context, arrow, next ?? context.manager.focusedKey);
    if (reached === null) break;
    next = reached;
  }
  navigateTo(context, next, event);
  return true;
}

/** The item one press of `arrow` moves to from `from`; null where it stays. */
function arrowStep(context: KeyContext, arrow: Arrow, from: Key | null): Key | null {
  const { delegate } = context;
  // Nothing focused (only so with virtual focus): Down starts at the first item, Up at the last.
  const fromEnd = arrow.vertical && arrow.wrapTo === "last";
  let next =
    from === null
      ? ((fromEnd ? delegate.getLastKey?.() : delegate.getFirstKey?.()) ?? null)
      : arrow.step(from);
  if (next === null && context.shouldFocusWrap) {
    next =
      arrow.wrapTo === "first"
        ? (delegate.getFirstKey?.(from) ?? null)
        : (delegate.getLastKey?.(from) ?? null);
  }
  return next;
}

function handleEdgeOrPage(context: KeyContext, key: string, event: KeyboardEvent): boolean {
  const { manager, delegate } = context;
  const focused = manager.focusedKey;
  const global = hasPrimaryModifier(event.modifiers);
  let target: Key | null | undefined;
  if (key === "home" || key === "end") {
    // Shift+Home with nothing focused has no anchor to extend from.
    if (focused === null && event.modifiers.includes("shift")) return false;
    target =
      key === "home"
        ? delegate.getFirstKey?.(focused, global)
        : delegate.getLastKey?.(focused, global);
  } else if (focused !== null) {
    const page = (from: Key): Key | null | undefined =>
      key === "pagedown" ? delegate.getKeyPageBelow?.(from) : delegate.getKeyPageAbove?.(from);
    target = page(focused);
    if (target === undefined) return false;
    for (let steps = takeKeyRun(event); steps > 1 && target !== null; steps -= 1) {
      const next = page(target);
      if (next === null || next === undefined) break;
      target = next;
    }
  }
  if (target === undefined) return false;
  event.preventDefault();
  navigateTo(context, target, event);
  return true;
}

function handleSelectionKey(context: KeyContext, key: string, event: KeyboardEvent): boolean {
  const { manager } = context;
  if (key === "a" || event.shortcutKey.toLowerCase() === "a") {
    if (
      !hasPrimaryModifier(event.modifiers) ||
      manager.selectionMode !== "multiple" ||
      context.disallowSelectAll
    ) {
      return false;
    }
    event.preventDefault();
    manager.selectAll();
    return true;
  }
  if (
    key !== "escape" ||
    context.escapeKeyBehavior !== "clearSelection" ||
    manager.disallowEmptySelection ||
    manager.selectedKeys.size === 0
  ) {
    return false;
  }
  event.preventDefault();
  manager.clearSelection();
  return true;
}

/** Whether the collection took `event`; a key it takes is prevented (so the host does not scroll or press). */
function handleKey(context: KeyContext, event: KeyboardEvent): boolean {
  const key = event.key.toLowerCase();
  const arrow = arrowOf(key, context.delegate, context.direction);
  if (arrow !== null) return handleArrow(context, arrow, event);
  if (key === "home" || key === "end" || key === "pagedown" || key === "pageup") {
    return handleEdgeOrPage(context, key, event);
  }
  return handleSelectionKey(context, key, event);
}

/** The keys a collection with virtual focus takes from its input. */
const VIRTUAL_KEYS: Readonly<Record<string, true>> = {
  arrowdown: true,
  arrowup: true,
  arrowleft: true,
  arrowright: true,
  pagedown: true,
  pageup: true,
};

/**
 * Keyboard and focus for a collection of items with roving focus (react-aria's
 * `useSelectableCollection`): arrows, Home/End, PageUp/PageDown, typeahead, Shift to extend a
 * range, Ctrl to move without selecting, Ctrl+A, Escape; Tab leaves because only the tab stop
 * is in the tab order. A key the collection does not take is left to run on.
 */
export function useSelectableCollection(
  props: UseSelectableCollectionProps,
): SelectableCollectionResult {
  const {
    selectionManager: manager,
    keyboardDelegate: delegate,
    orientation = "vertical",
    autoFocus = false,
  } = props;
  const selectOnFocus = props.selectOnFocus ?? manager.selectionBehavior === "replace";
  const { typeSelectProps } = useTypeSelect({
    keyboardDelegate: delegate,
    selectionManager: manager,
    onTypeSelect: selectOnFocus ? (key) => manager.replaceSelection(key) : undefined,
  });
  const context: KeyContext = {
    manager,
    delegate,
    shouldFocusWrap: props.shouldFocusWrap ?? false,
    selectOnFocus,
    disallowSelectAll: props.disallowSelectAll ?? false,
    escapeKeyBehavior: props.escapeKeyBehavior ?? "clearSelection",
    vertical: orientation !== "horizontal",
    horizontal: orientation !== "vertical",
    direction: props.direction ?? "ltr",
  };
  const virtual = useContext(VirtualFocusContext);
  // Whether the person or the app has had a say in the selection since the list mounted.
  const hasSelected = useRef(false);
  useLayoutEffect(() => {
    if (!manager.isEmpty) hasSelected.current = true;
  });
  const { keyboardProps } = useKeyboard({
    onKeyDown: (event) => {
      // The first Tab only shows the focus the list has had since the start; for the person that
      // is focus arriving, so a selection that follows focus follows it now. A list whose selection
      // someone has touched is not arriving: what they cleared stays cleared.
      if (
        focusReveals.has(event) &&
        selectOnFocus &&
        !hasSelected.current &&
        manager.isEmpty &&
        manager.focusedKey !== null
      ) {
        manager.replaceSelection(manager.focusedKey);
      }
      let handled: boolean;
      if (virtual === null) {
        // Arrow keys, Home/End and typing belong to a text field inside an item.
        handled =
          event.target.kind !== "input" &&
          (handleKey(context, event) ||
            (props.disallowTypeAhead !== true && typeSelectProps.onKeyDown?.(event) === true));
      } else {
        // The keys come from the input that holds focus: it keeps typing, Home/End, Ctrl+A and Escape.
        const key = event.key.toLowerCase();
        handled = Object.hasOwn(VIRTUAL_KEYS, key) && handleKey(context, event);
      }
      if (!handled) event.continuePropagation();
    },
  });
  const onKeys = keyboardProps.onKeyDown;
  useLayoutEffect(() => {
    if (virtual === null || onKeys === undefined) return undefined;
    return holdSlot(virtual.keys, onKeys);
  }, [virtual, onKeys]);
  const clearFocus = useEvent((): void => manager.setFocusedKey(null));
  const { focusedKey } = manager;
  const activeId =
    virtual === null || focusedKey === null || manager.collection.getItem(focusedKey) === null
      ? null
      : virtualItemId(virtual.idPrefix, focusedKey);
  useLayoutEffect(() => {
    if (virtual === null) return undefined;
    return holdSlot(virtual.clear, clearFocus);
  }, [virtual, clearFocus]);
  useLayoutEffect(() => {
    if (virtual === null) return undefined;
    virtual.setActiveId(activeId);
    return () => virtual.setActiveId(null);
  }, [virtual, activeId]);
  // A collection that opens on its first item: refocus it whenever the input's changes dropped the focus.
  const firstKey = virtual?.focusFirst === true ? (delegate.getFirstKey?.() ?? null) : null;
  // The key this effect focused itself: when the list is re-ranked it follows the new first item,
  // but a key the person moved to is left alone.
  const autoFocused = useRef<Key | null>(null);
  useLayoutEffect(() => {
    if (firstKey === null) return;
    if (focusedKey === null || (focusedKey === autoFocused.current && focusedKey !== firstKey)) {
      autoFocused.current = firstKey;
      manager.setFocusedKey(firstKey);
    }
  }, [focusedKey, firstKey, manager]);
  // The input holds focus for as long as the collection shows its focused item.
  const setFocused = useEvent((): void => manager.setFocused(true));
  useEffect(() => {
    if (virtual !== null) setFocused();
  }, [virtual, setFocused]);

  const onFocusWithin = useEvent((): void => manager.setFocused(true));
  const onBlurWithin = useEvent((): void => manager.setFocused(false));
  const focusOnMount = React.useEffectEvent((): void => {
    if (autoFocus === false) return;
    let key: Key | null = null;
    if (autoFocus === "first") key = delegate.getFirstKey?.() ?? null;
    else if (autoFocus === "last") key = delegate.getLastKey?.() ?? null;
    const selected = manager.firstSelectedKey;
    if (selected !== null && manager.canSelectItem(selected)) key = selected;
    manager.setFocused(true);
    const focused = key ?? tabStopOf(manager, delegate);
    // The item focuses itself once it hears of it.
    if (focused !== null) handOnMountFocus(props.root?.current ?? null);
    manager.setFocusedKey(focused);
  });
  useEffect(() => focusOnMount(), []);

  return {
    collectionProps: { ...keyboardProps, onFocusWithin, onBlurWithin },
    tabStopKey: tabStopOf(manager, delegate),
  };
}

function tabStopOf(manager: CollectionSelectionManager, delegate: KeyboardDelegate): Key | null {
  const { focusedKey, firstSelectedKey } = manager;
  if (focusedKey !== null && manager.collection.getItem(focusedKey) !== null) return focusedKey;
  if (
    firstSelectedKey !== null &&
    manager.collection.getItem(firstSelectedKey) !== null &&
    !manager.isDisabled(firstSelectedKey)
  ) {
    return firstSelectedKey;
  }
  return delegate.getFirstKey?.() ?? null;
}
