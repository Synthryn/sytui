import { omitUndefined } from "../../runtime/optional.ts";
import {
  useState,
  Fragment,
  createElement,
  useContext,
  useEffect,
  useId,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { startTimer, type Timer } from "../../runtime/timers.ts";
import { useSubmenuTriggerState } from "../shared/lazy-stately.ts";
import type { Key, ListState, Node } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import type { DirectKeyEvent } from "../../direct-event-types.ts";
import { HeaderContext, itemPosition, useSelectableItem } from "../shared/collections/index.ts";
import type { LayoutEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  content,
  propsOf,
  useListBehavior,
  useListCollectionState,
  type ListBehaviorProps,
  type ListCollectionProps,
} from "../shared/list-collection.ts";
import {
  toIntrinsicProps,
  forwardedAttributes,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { emptyRow } from "../shared/row.ts";
import { useCardPadding } from "../shared/spacing.ts";
import { useMergedRefs, useEvent, useHandleRef } from "../shared/utils.ts";
import { OverlayTriggerStateContext } from "../popover/overlay-trigger-state.ts";
import { PopoverContext, type PopoverProps } from "../popover/popover.ts";
import { MENU_ITEM_CLASS_NAME, type MenuItemRenderProps } from "./menu-item.ts";
import { MENU_SECTION_CLASS_NAME, type MenuSectionProps } from "./menu-section.ts";
import {
  RootMenuTriggerStateContext,
  SubmenuHoldContext,
  SubmenuStateContext,
} from "./menu-state.ts";
import type { SubmenuItemProps } from "./submenu-trigger.ts";
import { inNestedOverlay } from "../shared/focus-scope.ts";
import { useRowClassName } from "../shared/lost-fills.ts";
import { useAscii } from "../../react/root-context.ts";
import { createParent } from "../shared/create-parent.ts";

export interface MenuRenderProps extends RenderValues {
  /** The menu has no items. */
  isEmpty: boolean;
  /** Focus is on one of the items. */
  isFocused: boolean;
  isFocusWithin: boolean;
}

export interface MenuProps<T = object> extends ListCollectionProps<T>, ListBehaviorProps {
  id?: string;
  /** Runs with the key of an item that is chosen (a press, Enter or Space), also in a Menu that selects. */
  onAction?: (key: Key) => void;
  /** Asks the enclosing `MenuTrigger` to close the menu: called after an item is chosen. */
  onClose?: () => void;
  /** What to show while there are no items. */
  renderEmptyState?: (values: MenuRenderProps) => ReactNode;
  className?: ClassNameProp<MenuRenderProps>;
  style?: StyleProp<MenuRenderProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Menu`: `MenuTrigger` and `SubmenuTrigger` supply the props of their menu. */
export const MenuContext = createSlotContext<MenuProps<never>, DirectHandle>();

/** A surface of its own: a menu is a card of commands, also outside a popover. */
const MENU_CLASS_NAME = "flex flex-col min-w-[20ch] rounded-lg bg-card overflow-hidden";

/** Calls a handler a hook put in a plain props record. */
function callProp(props: Readonly<Record<string, unknown>>, name: string, event: unknown): void {
  const handler = props[name];
  if (typeof handler === "function") Reflect.apply(handler, undefined, [event]);
}

interface OptionProps {
  node: Node<unknown>;
  state: ListState<unknown>;
  tabStopKey: Key | null;
  onAction: ((key: Key) => void) | undefined;
  onClose: (() => void) | undefined;
  itemRef: Ref<DirectHandle> | undefined;
  onFocusedLayout: () => void;
  onPointerFocus: (key: Key) => void;
}

/** How long a pointer rests on an item before its submenu opens, and may stray off it after. */
const SUBMENU_HOVER_MS = 200;

interface SubmenuLink {
  state: ReturnType<typeof useSubmenuTriggerState>;
  /** The id of the item the submenu is anchored to. */
  id: string;
}

/** Shown at the trailing edge of an item that opens a submenu; it points the way the submenu opens. */
const SUBMENU_CHEVRON = { ltr: "\u203a", rtl: "\u2039" };
const ASCII_SUBMENU_CHEVRON = { ltr: ">", rtl: "<" };

type HoverProps = Pick<
  Parameters<typeof useHover>[0],
  "onHoverStart" | "onHoverEnd" | "onHoverChange"
>;

/**
 * Hovering an item focuses it, as moving the arrow keys does, and opens its submenu after a moment; a
 * list the arrow keys scroll under a resting pointer keeps the focus they set.
 */
function useItemHover(
  own: HoverProps,
  isDisabled: boolean,
  focus: () => void,
  open: (() => void) | undefined,
): ReturnType<typeof useHover> {
  const delay = useDelay(SUBMENU_HOVER_MS);
  return useHover(
    omitUndefined({
      isDisabled,
      onHoverStart: (event: StateEvent) => {
        if (event.keyboardScroll !== true) {
          focus();
          if (open !== undefined && !isDisabled) delay.start(open);
        }
        own.onHoverStart?.(event);
      },
      onHoverEnd: (event: StateEvent) => {
        delay.cancel();
        own.onHoverEnd?.(event);
      },
      onHoverChange: own.onHoverChange,
    }),
  );
}

/** One pending call at a time, `ms` after the last `start`; dropped on unmount. */
function useDelay(ms: number): { start: (run: () => void) => void; cancel: () => void } {
  const [delay] = useState(() => {
    let timer: Timer | undefined;
    const cancel = (): void => timer?.cancel();
    return {
      start: (run: () => void): void => {
        cancel();
        timer = startTimer(run, ms);
      },
      cancel,
    };
  });
  useEffect(() => delay.cancel, [delay]);
  return delay;
}

function MenuItemView(props: OptionProps & { submenu?: SubmenuLink }): ReactElement {
  const { node, state, submenu } = props;
  const manager = state.selectionManager;
  const itemProps = propsOf<SubmenuItemProps>(node);
  const { direction } = useLocale();
  const chevrons = useAscii() ? ASCII_SUBMENU_CHEVRON : SUBMENU_CHEVRON;
  const isTrigger = submenu !== undefined;
  const own = itemProps.onAction;
  const menuAction = props.onAction;
  // An item with nothing to select still presses (and closes the menu).
  const acts =
    own !== undefined || menuAction !== undefined || isTrigger || manager.selectionMode === "none";
  const holdParent = useContext(SubmenuHoldContext);
  const selectable = useSelectableItem({
    selectionManager: manager,
    key: node.key,
    isTabStop: props.tabStopKey === node.key,
    shouldSelectOnPressUp: true,
    actionKeys: ["enter", "space"],
    actsWithSelection: true,
    onAction: acts
      ? () => {
          own?.();
          menuAction?.(node.key);
        }
      : undefined,
    ref: props.itemRef,
    onPointerFocus: props.onPointerFocus,
  });
  const { hoverProps, isHovered } = useItemHover(
    itemProps,
    selectable.isDisabled,
    () => {
      holdParent?.();
      selectable.focusByPointer();
    },
    submenu === undefined ? undefined : () => submenu.state.open(null),
  );
  const isOpen = submenu?.state.isOpen ?? false;
  const values: MenuItemRenderProps = {
    isHovered,
    isPressed: selectable.isPressed,
    isSelected: selectable.isSelected,
    isFocused: selectable.isFocused,
    isFocusVisible: selectable.isFocusVisible,
    isDisabled: selectable.isDisabled,
    selectionMode: manager.selectionMode,
    selectionBehavior: manager.selectionBehavior,
    allowsSelection: selectable.allowsSelection,
    hasAction: selectable.hasAction,
    hasSubmenu: isTrigger,
    isOpen,
    ...(isOpen ? { state: "open" } : {}),
  };
  const resolved = useRenderProps({
    ...forwardedAttributes(itemProps),
    className: itemProps.className,
    style: itemProps.style,
    children: itemProps.children,
    values,
    defaultClassName: useRowClassName(MENU_ITEM_CLASS_NAME),
  });
  const host: Record<string, unknown> = {
    ...selectable.itemProps,
    ...hoverProps,
    onLayoutChange: selectable.isFocused ? props.onFocusedLayout : undefined,
  };
  if (!selectable.isDisabled) {
    if (submenu !== undefined) {
      const openKey = direction === "rtl" ? "arrowleft" : "arrowright";
      host.onPressStart = (event: PressEvent): void => {
        if (event.pointerType !== "keyboard") manager.setFocusedKey(node.key);
      };
      host.onPress = (event: PressEvent): void =>
        submenu.state.open(event.pointerType === "keyboard" ? "first" : null);
      host.onKeyDown = (event: DirectKeyEvent): void => {
        if (event.key.toLowerCase() !== openKey) return;
        event.preventDefault();
        event.stopPropagation();
        submenu.state.open("first");
      };
    } else {
      const closes = itemProps.closeOnSelect ?? manager.selectionMode !== "multiple";
      host.onPress = (event: PressEvent): void => {
        callProp(selectable.itemProps, "onPress", event);
        if (closes) props.onClose?.();
      };
    }
  }
  const { children, ...rest } = resolved;
  return createElement(
    "div",
    toIntrinsicProps({
      ...host,
      ...(submenu === undefined ? {} : { id: submenu.id }),
      "aria-label": itemProps["aria-label"],
      ...itemPosition(props.state.collection, node.key),
      "aria-checked": manager.selectionMode === "none" ? undefined : selectable.isSelected,
      "aria-haspopup": isTrigger ? "menu" : undefined,
      "aria-expanded": isTrigger ? isOpen : undefined,
      ...rest,
      role:
        manager.selectionMode === "single"
          ? "menuitemradio"
          : manager.selectionMode === "multiple"
            ? "menuitemcheckbox"
            : "menuitem",
      ref: selectable.ref,
    }),
    isTrigger
      ? [
          createElement("div", { key: "label", className: "flex-1" }, content(children)),
          createElement("span", { key: "chevron", "aria-hidden": true }, chevrons[direction]),
        ]
      : content(children),
  );
}

/** A submenu trigger: the item, and the submenu's popover anchored to it. */
function SubmenuOption(props: OptionProps): ReactElement {
  const root = useContext(RootMenuTriggerStateContext);
  if (root === null) throw new Error("A SubmenuTrigger needs a MenuTrigger around its Menu");
  const submenu = useSubmenuTriggerState({ triggerKey: props.node.key }, root);
  const id = useId();
  const anchor = useHandleRef();
  const itemRef = useMergedRefs<DirectHandle>(anchor, props.itemRef);
  const popover = propsOf<SubmenuItemProps>(props.node).submenu;
  const manager = props.state.selectionManager;
  // Focus that moves to another item closes the submenu, after time to reach it with the pointer.
  const strayed = submenu.isOpen && manager.focusedKey !== props.node.key;
  const close = useEvent(() => submenu.close());
  useEffect(() => {
    if (!strayed) return undefined;
    const timer = startTimer(close, SUBMENU_HOVER_MS);
    return () => timer.cancel();
  }, [strayed, close]);
  // Non-modal: the root menu's popover dismisses on an outside press, and Escape closes one level.
  const popoverProps: PopoverProps = {
    triggerRef: anchor,
    trigger: "SubmenuTrigger",
    placement: "end start",
    isNonModal: true,
  };
  const menuProps: MenuProps<never> = {
    "aria-labelledby": id,
    autoFocus: submenu.focusStrategy ?? true,
    onClose: root.close,
  };
  return createElement(
    Fragment,
    null,
    createElement(MenuItemView, { ...props, itemRef, submenu: { state: submenu, id } }),
    createElement(
      Provider,
      {
        values: [
          provide(OverlayTriggerStateContext, submenu),
          provide(SubmenuStateContext, submenu),
          provide(PopoverContext, popoverProps),
          provide(MenuContext, menuProps),
          provide(SubmenuHoldContext, () => manager.setFocusedKey(props.node.key)),
        ],
      },
      popover,
    ),
  );
}

function MenuOption(props: OptionProps): ReactElement {
  const submenu = propsOf<SubmenuItemProps>(props.node).submenu;
  return submenu === undefined
    ? createElement(MenuItemView, props)
    : createElement(SubmenuOption, props);
}

function MenuSectionView(props: { node: Node<unknown>; children?: ReactNode }): ReactElement {
  const { node } = props;
  const headerId = useId();
  const sectionProps = propsOf<MenuSectionProps>(node);
  const hasHeader = node.rendered !== undefined && node.rendered !== null;
  const resolved = useRenderProps({
    ...forwardedAttributes(sectionProps),
    className: sectionProps.className,
    style: sectionProps.style,
    values: {},
    defaultClassName: MENU_SECTION_CLASS_NAME,
  });
  const { children: _children, ...rest } = resolved;
  return createElement(
    "div",
    toIntrinsicProps({
      ...rest,
      "aria-label": sectionProps["aria-label"],
      "aria-labelledby": hasHeader ? headerId : undefined,
      role: "group",
    }),
    createElement(HeaderContext.Provider, { value: { id: headerId } }, node.rendered),
    props.children,
  );
}

function OwnedMenu<T>(props: {
  props: MenuProps<T>;
  forwardedRef: Ref<DirectHandle> | undefined;
}): ReactElement {
  const state = useListCollectionState<T>(props.props);
  const { direction } = useLocale();
  const submenu = useContext(SubmenuStateContext);
  const cardPadding = useCardPadding();
  const merged = props.props;
  const behavior = useListBehavior(
    state,
    omitUndefined({
      autoFocus: merged.autoFocus,
      shouldFocusWrap: merged.shouldFocusWrap ?? true,
      escapeKeyBehavior: merged.escapeKeyBehavior ?? "none",
      disallowTypeAhead: merged.disallowTypeAhead,
      disallowSelectAll: merged.disallowSelectAll,
      disabledBehavior: merged.disabledBehavior,
      ref: props.forwardedRef,
    }),
  );
  const isEmpty = state.collection.size === 0;
  const values: MenuRenderProps = {
    isEmpty,
    isFocused: state.selectionManager.isFocused,
    isFocusWithin: state.selectionManager.isFocused,
  };
  const resolved = useRenderProps({
    ...forwardedAttributes(merged),
    className: merged.className,
    style: merged.style,
    values,
    defaultClassName: `${MENU_CLASS_NAME}${cardPadding}`,
  });
  // A popover places its content after mounting, when native focus can first reach an item.
  const placed = useRef(false);
  const focusOnPlacement = useEvent((_event: LayoutEvent): void => {
    if (placed.current) return;
    placed.current = true;
    const { autoFocus } = merged;
    if (autoFocus === undefined || autoFocus === false) return;
    const key = state.selectionManager.focusedKey;
    if (key !== null) behavior.items.get(key)?.focus();
  });
  const closeKey = direction === "rtl" ? "arrowright" : "arrowleft";
  const onKeyDown = (event: DirectKeyEvent): void => {
    if (inNestedOverlay(behavior.root.current, event.target)) return;
    if (submenu !== null && event.key.toLowerCase() === closeKey) {
      event.preventDefault();
      event.stopPropagation();
      submenu.close();
      return;
    }
    behavior.collectionProps.onKeyDown?.(event);
  };
  const option = (node: Node<unknown>): ReactElement =>
    createElement(MenuOption, {
      key: node.key,
      node,
      state,
      tabStopKey: behavior.tabStopKey,
      onAction: merged.onAction,
      onClose: merged.onClose,
      itemRef: behavior.itemRef(node.key),
      onFocusedLayout: behavior.onFocusedLayout,
      onPointerFocus: behavior.onPointerFocus,
    });
  const nodes: ReactElement[] = [];
  for (const node of state.collection) {
    if (node.type !== "section") {
      nodes.push(option(node));
      continue;
    }
    const children = [...(state.collection.getChildren?.(node.key) ?? [])];
    nodes.push(createElement(MenuSectionView, { key: node.key, node }, ...children.map(option)));
  }
  if (isEmpty) nodes.push(...emptyRow(content(merged.renderEmptyState?.(values))));
  const { children: _children, ...rest } = resolved;
  return createParent(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      ...rest,
      ...behavior.collectionProps,
      onKeyDown,
      onLayoutChange: focusOnPlacement,
      role: "menu",
      ref: behavior.rootRef,
    }),
    nodes,
  );
}

/**
 * A list of commands: static `MenuItem`s, `MenuSection`s and `SubmenuTrigger`s, or `items` with a
 * function child. Arrows, Home, End and typing move focus; Enter, Space or a press runs the item's
 * action or selects it (per `selectionMode`) and closes the menu. Put it in a `Popover` under a
 * `MenuTrigger`; ArrowLeft (ArrowRight in right-to-left locales) closes a submenu.
 */
export function Menu<T = object>(props: MenuProps<T>): ReactElement {
  const [merged, ref] = useContextProps<MenuProps<T>, DirectHandle, MenuProps<never>>(
    props,
    MenuContext,
  );
  return createElement(OwnedMenu<T>, { props: merged, forwardedRef: ref });
}
