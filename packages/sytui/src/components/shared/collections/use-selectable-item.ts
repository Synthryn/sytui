import * as React from "react";
import { useContext, useEffect, useRef, type Ref } from "react";
import type { Key } from "react-stately";
import { getFocused } from "../../../direct-focus.ts";
import type { DirectHandle } from "../../../react/index.ts";
import type { KeyboardEvent, PressEvent } from "../events.ts";
import { useFocusable } from "../focus.ts";
import { usePress } from "../press.ts";
import { HIT_SLOP } from "../sizing.ts";
import { hasNonContiguousModifier, hasPrimaryModifier } from "./modifiers.ts";
import type { CollectionSelectionManager } from "./use-selectable-collection.ts";
import { VirtualFocusContext, holdSlot, virtualItemId } from "./virtual-focus.ts";

/** What selects an item: a press, with the modifiers held. */
export interface SelectGesture {
  pointerType: "keyboard" | "mouse";
  modifiers?: readonly string[] | undefined;
}

/**
 * Selects `key` the way React Aria does for a press: Shift extends the range, Ctrl toggles, a
 * plain press toggles in `selectionBehavior: "toggle"` and replaces in `"replace"`, and a single
 * selection replaces (or toggles the selected one off unless the selection cannot be empty).
 * Ctrl or Alt with a key press toggles in any mode.
 */
export function selectItem(
  manager: Pick<
    CollectionSelectionManager,
    | "selectionMode"
    | "selectionBehavior"
    | "select"
    | "toggleSelection"
    | "extendSelection"
    | "replaceSelection"
  >,
  key: Key,
  gesture: SelectGesture,
): void {
  const modifiers = gesture.modifiers ?? [];
  if (gesture.pointerType === "keyboard" && hasNonContiguousModifier(modifiers)) {
    manager.toggleSelection(key);
  } else if (manager.selectionMode === "single") {
    manager.select(key);
  } else if (manager.selectionMode === "multiple") {
    if (modifiers.includes("shift")) manager.extendSelection(key);
    else if (manager.selectionBehavior === "toggle" || hasPrimaryModifier(modifiers)) {
      manager.toggleSelection(key);
    } else manager.replaceSelection(key);
  }
}

export interface UseSelectableItemProps {
  selectionManager: CollectionSelectionManager;
  key: Key;
  /** The key that is selected, disabled and acted on when it differs from the focus `key`: a table cell stands for its row. Default `key`. */
  selectionKey?: Key | undefined;
  /** This item is the one Tab reaches (`useSelectableCollection().tabStopKey === key`). */
  isTabStop?: boolean | undefined;
  /** Select (or act) when the press is released instead of when it starts: menus and select lists. */
  shouldSelectOnPressUp?: boolean | undefined;
  /** Focus stays in another element (a combo box input); the item is never focused natively. Default: inside a `VirtualFocusContext`. */
  shouldUseVirtualFocus?: boolean | undefined;
  /** The item's primary or secondary action (see `hasAction`). */
  onAction?: (() => void) | undefined;
  /** The action runs on every press, also of an item the press selects: menu items. */
  actsWithSelection?: boolean | undefined;
  /** Keys that run the action of an item that has one. Default `["enter"]`; menus add `"space"`. */
  actionKeys?: readonly ("enter" | "space")[] | undefined;
  /** Moves native focus to the item. Default: `ref.focus()`; rows with focusable cells override. */
  focus?: (() => void) | undefined;
  ref?: Ref<DirectHandle> | undefined;
  /** The pointer is about to move the collection's focused key to this item. */
  onPointerFocus?: ((key: Key) => void) | undefined;
}

export interface SelectableItemResult {
  /** Spread on the item's host element. */
  itemProps: Record<string, unknown>;
  /** Attach to the host element: it fills the caller's ref as well. */
  ref: Ref<DirectHandle> | undefined;
  /**
   * Focuses the item because the pointer is over it, as the arrow keys would, except that nothing
   * scrolls to it: the pointer is already there.
   */
  focusByPointer(): void;
  isPressed: boolean;
  isSelected: boolean;
  /** The collection's focused item, while the collection has focus. */
  isFocused: boolean;
  isFocusVisible: boolean;
  /** Not focusable, not selectable: in `disabledKeys` (or `isDisabled`) with `disabledBehavior: "all"`. */
  isDisabled: boolean;
  allowsSelection: boolean;
  /** Pressing the item runs `onAction`. */
  hasAction: boolean;
}

function isSpace(key: string): boolean {
  return key === " " || key === "space";
}

/** Moves focus to the item when its collection's focused key is the item's. */
function useFocusKeyedItem(
  focusable: ReturnType<typeof useFocusable>,
  focus: (() => void) | undefined,
  manager: { readonly isFocused: boolean; readonly childFocusStrategy: unknown },
  wanted: boolean,
): void {
  const handle = focusable.handle;
  // The strategy is only a trigger: a change of it focuses the item again.
  const focusItem = React.useEffectEvent((_strategy: unknown) => {
    if (focus !== undefined) focus();
    else if (!focusable.isFocused) handle.current?.focus();
  });
  useEffect(() => {
    // A pointer press already focused the item natively; a second focus() mid-press drops its release.
    if (!wanted || !manager.isFocused) return;
    focusItem(manager.childFocusStrategy);
  }, [wanted, manager.isFocused, manager.childFocusStrategy]);
}

function focusFromPointer(
  props: UseSelectableItemProps,
  handle: { readonly current: DirectHandle | null },
  virtual: object | null,
  isDisabled: boolean,
): void {
  const { selectionManager: manager, key, shouldUseVirtualFocus = virtual !== null } = props;
  if (manager.focusedKey !== key) props.onPointerFocus?.(key);
  manager.setFocused(true);
  manager.setFocusedKey(key);
  // Native focus moves here, so the effect that follows the focused key finds it done.
  if (!shouldUseVirtualFocus && !isDisabled) handle.current?.focus({ preventScroll: true });
}

/** What Enter does to the focused item when the input that holds focus forwards it. */
function useVirtualPress(
  virtual: { readonly press: Parameters<typeof holdSlot>[0] } | null,
  press: () => void,
): void {
  useEffect(() => (virtual === null ? undefined : holdSlot(virtual.press, press)));
}

/**
 * As on the web, a double click runs the action a press leaves to Enter. One on a control inside
 * the item focused that control, not the item (`handle`, null with virtual focus), and is its own.
 */
function doubleClickProps(
  handle: { readonly current: DirectHandle | null } | null,
  act: () => void,
): { onDoubleClick: () => void } {
  return {
    onDoubleClick: () => {
      if (handle === null || getFocused(handle.current) === handle.current) act();
    },
  };
}

/**
 * Press, selection and focus of one collection item (react-aria's `useSelectableItem`).
 * Roving focus: only the tab stop is in the tab order, and moving the collection's focused
 * key moves native focus to the item. A press selects (or, with `onAction`, acts) the way
 * RAC does for `selectionMode` and `selectionBehavior`: with an action and nothing to select,
 * or in toggle mode with an empty selection, the action is primary and replaces selecting;
 * in replace mode the action is secondary (Enter) and Space still selects.
 */
export function useSelectableItem(props: UseSelectableItemProps): SelectableItemResult {
  const virtual = useContext(VirtualFocusContext);
  const {
    selectionManager: manager,
    key,
    selectionKey = key,
    isTabStop = false,
    shouldSelectOnPressUp = false,
    shouldUseVirtualFocus = virtual !== null,
    onAction,
    actionKeys = ["enter"],
  } = props;
  const isDisabled = manager.isDisabled(selectionKey);
  const allowsSelection = !isDisabled && manager.canSelectItem(selectionKey);
  const allowsActions = onAction !== undefined && !isDisabled;
  const replaces = manager.selectionBehavior === "replace";
  const alongside = props.actsWithSelection === true;
  const hasPrimaryAction =
    allowsActions &&
    !alongside &&
    (replaces ? !allowsSelection : !allowsSelection || manager.isEmpty);
  const hasAction =
    hasPrimaryAction ||
    (allowsActions && allowsSelection && replaces) ||
    (allowsActions && alongside);
  // The key stroke a keyboard press comes from: the host reports a press without it.
  const stroke = useRef<{ key: string; modifiers: readonly string[] }>({ key: "", modifiers: [] });
  const isFocusedKey = manager.focusedKey === key;
  // A mouse press acts only when the action was primary before the press changed the selection.
  const hadPrimaryAction = useRef(false);

  const focusable = useFocusable({
    isDisabled,
    excludeFromTabOrder: !isTabStop,
    ref: props.ref,
    onFocus: (event) => {
      // Focus entering a collection whose selection follows it selects the focused item.
      if (
        replaces &&
        allowsSelection &&
        event.focusVisible === true &&
        !manager.isFocused &&
        manager.isEmpty
      ) {
        manager.replaceSelection(selectionKey);
      }
      manager.setFocusedKey(key);
    },
    onKeyDown: (event: KeyboardEvent) => {
      stroke.current = { key: event.key.toLowerCase(), modifiers: event.modifiers };
      event.continuePropagation();
    },
  });

  const act = (): void => onAction?.();
  const select = (event: PressEvent): void => {
    selectItem(manager, selectionKey, {
      pointerType: event.pointerType,
      modifiers: event.pointerType === "keyboard" ? stroke.current.modifiers : event.modifiers,
    });
  };
  const { pressProps, isPressed } = usePress({
    isDisabled: !allowsSelection && !allowsActions,
    onPressStart: (event) => {
      if (event.pointerType === "keyboard") {
        // Enter never selects an item that has an action; only Space does.
        const acts = shouldSelectOnPressUp ? hasAction : allowsActions;
        if ((alongside || !acts || isSpace(stroke.current.key)) && allowsSelection) select(event);
      } else {
        hadPrimaryAction.current = hasPrimaryAction;
        if (!shouldUseVirtualFocus) manager.setFocusedKey(key);
        if (!shouldSelectOnPressUp && allowsSelection && !hasPrimaryAction) select(event);
      }
    },
    onPress: (event) => {
      if (alongside) {
        if (shouldSelectOnPressUp && allowsSelection && event.pointerType !== "keyboard") {
          select(event);
        }
        if (allowsActions) act();
      } else if (event.pointerType === "keyboard") {
        const pressed = stroke.current.key;
        // Space selects what can be selected; it acts only on an item that cannot.
        const runs = isSpace(pressed)
          ? actionKeys.includes("space") && !allowsSelection
          : pressed === "enter";
        if (hasAction && runs) act();
      } else if (hadPrimaryAction.current && hasPrimaryAction) act();
      else if (shouldSelectOnPressUp && allowsSelection) select(event);
    },
  });

  useFocusKeyedItem(
    focusable,
    props.focus,
    manager,
    isFocusedKey && !shouldUseVirtualFocus && !isDisabled,
  );

  const isFocused = isFocusedKey && manager.isFocused;
  useVirtualPress(isFocusedKey ? virtual : null, () => {
    if (hasAction) act();
    else if (allowsSelection) selectItem(manager, selectionKey, { pointerType: "keyboard" });
  });
  return {
    itemProps: {
      hitSlop: HIT_SLOP,
      // The host gives a collection item a Ctrl+Space press route, which adds it to the selection.
      collectionItem: true,
      ...focusable.focusableProps,
      ...(virtual === null ? {} : { id: virtualItemId(virtual.idPrefix, key) }),
      ...(shouldUseVirtualFocus ? { focusable: false } : {}),
      ...pressProps,
      ...(allowsActions && allowsSelection && replaces && !alongside
        ? doubleClickProps(shouldUseVirtualFocus ? null : focusable.handle, act)
        : {}),
    },
    ref: focusable.ref,
    focusByPointer: () => focusFromPointer(props, focusable.handle, virtual, isDisabled),
    isPressed,
    isSelected: manager.isSelected(selectionKey),
    isFocused,
    isFocusVisible: shouldUseVirtualFocus ? isFocused : focusable.isFocusVisible,
    isDisabled,
    allowsSelection,
    hasAction,
  };
}
