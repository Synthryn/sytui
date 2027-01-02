import { LOST_HOVER, useLostFills } from "../shared/lost-fills.ts";
import { bracketed } from "../shared/brackets.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { Key, ListState, Node } from "react-stately";
import type { DirectKeyEvent } from "../../direct-event-types.ts";
import { useDrawing } from "../../react/root-context.ts";
import { getFocused } from "../../direct-focus.ts";
import { ButtonContext } from "../button/button.ts";
import { itemPosition } from "../shared/collections/positions.ts";
import type { CollectionSourceProps } from "../shared/collections/index.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  content,
  isWithin,
  propsOf,
  useListBehavior,
  useListCollectionState,
  useListItem,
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
import { EMPTY_CLASS_NAME } from "../shared/row.ts";
import { DEFAULT_SLOT, provide, Provider } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { useHandleRef, useMergedRefs } from "../shared/utils.ts";
import { TagGroupContext, type TagGroupValue } from "./tag-group.ts";
import { TAG_CLASS_NAME, type TagProps } from "./tag.ts";
import { focusRing, useControl, type ControlSize } from "../shared/control.ts";
import { createParent } from "../shared/create-parent.ts";

export interface TagListRenderProps extends RenderValues {
  isEmpty: boolean;
  isFocused: boolean;
  isFocusWithin: boolean;
}

export interface TagListProps<T = object> extends CollectionSourceProps<T> {
  /** What to show while there are no tags. */
  renderEmptyState?: (values: TagListRenderProps) => ReactNode;
  className?: ClassNameProp<TagListRenderProps>;
  style?: StyleProp<TagListRenderProps>;
}

/**
 * A list with no tags and nothing to show for that stays one row high: a box without a size takes
 * no focus. The fill says where the focus is.
 */
const EMPTY_TAG_LIST_CLASS_NAME = "min-h-[1lh] focus-visible:bg-muted";

const TAG_CELL_CLASS_NAME = "flex flex-row items-center self-stretch gap-1";

const tagString = defineStrings("tagGroup", {
  en: { remove: "Remove" },
  de: { remove: "Entfernen" },
  ja: { remove: "削除" },
  he: { remove: "הסר" },
});

function TagRow(props: {
  node: Node<unknown>;
  state: ListState<unknown>;
  tabStopKey: Key | null;
  itemRef: Ref<DirectHandle>;
  onFocusedLayout: () => void;
  remove: ((key: Key) => void) | undefined;
  size: ControlSize | undefined;
  /** The remove button takes its own tag, whatever is selected. */
  removeOne: ((key: Key) => void) | undefined;
}): ReactElement {
  const { node, state } = props;
  const { locale } = useLocale();
  const tagProps = propsOf<TagProps>(node);
  const row = useRef<DirectHandle | null>(null);
  const ref = useMergedRefs<DirectHandle>(row, props.itemRef);
  const control = useControl(props.size);
  const lost = useLostFills();
  const item = useListItem({
    manager: state.selectionManager,
    node,
    props: tagProps,
    isTabStop: props.tabStopKey === node.key,
    ref,
    onFocusedLayout: props.onFocusedLayout,
    // Focus already on the remove button stays there.
    focus: () => {
      if (!isWithin(getFocused(row.current), row.current)) row.current?.focus();
    },
    defaultClassName: `${TAG_CLASS_NAME} ${focusRing(control)} ${control.box.replace(` ${control.radius}`, "")} ${control.padding} rounded-full${lost ? ` relative ${LOST_HOVER} data-[selected]:data-[disabled]:inverse` : ""}`,
  });
  const { children, ...resolved } = item.resolved;
  const { remove } = props;
  const label = `${tagString(locale, "remove")} ${node.textValue}`.trim();
  const buttons = provide(ButtonContext, {
    slots: {
      [DEFAULT_SLOT]: {
        variant: "quiet",
        size: "small",
        className: "self-center",
        excludeFromTabOrder: true,
      },
      remove: {
        variant: "quiet",
        size: "small",
        // The tag's own padding and gap already space the sign.
        className: "self-center px-0",
        excludeFromTabOrder: true,
        "aria-label": label,
        isDisabled: item.values.isDisabled || remove === undefined,
        onPress: () => props.removeOne?.(node.key),
      },
    },
  });
  const name = tagProps["aria-label"] ?? (node.textValue || undefined);
  // Only a selected tag keeps a fill in 16 colours; brackets give the others their shape.
  const bare = lost && (!item.values.isSelected || item.values.isDisabled);
  const cell = createElement(
    "div",
    // Named like its tag: the sign of its remove button is the button's, not the cell's.
    { role: "gridcell", "aria-label": name, className: TAG_CELL_CLASS_NAME },
    createElement(Provider, { values: [buttons] }, content(children)),
  );
  return createElement(
    "div",
    toIntrinsicProps({
      ...item.hostProps,
      "aria-label": name,
      "aria-selected":
        state.selectionManager.selectionMode === "none" ? undefined : item.values.isSelected,
      ...itemPosition(state.collection, node.key),
      ...resolved,
      // Focus on the remove button (a click) makes its tag the collection's focused one.
      onFocusWithin: () => {
        if (state.selectionManager.focusedKey !== node.key) {
          state.selectionManager.setFocusedKey(node.key);
        }
      },
      role: "row",
      ref: item.ref,
    }),
    bare ? bracketed(cell, true) : cell,
  );
}

/** Removing the last tag while it holds focus leaves the focus on the list. */
function useFocusWhenEmptied(
  ref: Ref<DirectHandle> | undefined,
  isEmpty: boolean,
  isFocused: boolean,
): Ref<DirectHandle> | undefined {
  const root = useHandleRef();
  const held = useRef(false);
  useLayoutEffect(() => {
    if (isEmpty && held.current) root.current?.focus();
    held.current = !isEmpty && isFocused;
  });
  return useMergedRefs<DirectHandle>(root, ref);
}

function TagListView<T>(props: {
  props: TagListProps<T>;
  state: ListState<T>;
  group: TagGroupValue;
}): ReactElement {
  const { props: merged, state, group } = props;
  const manager = state.selectionManager;
  const settings = group.props;
  const behavior = useListBehavior(
    state,
    omitUndefined({
      orientation: "both",
      layout: "grid",
      autoFocus: settings.autoFocus,
      shouldFocusWrap: settings.shouldFocusWrap ?? true,
      escapeKeyBehavior: settings.escapeKeyBehavior,
      disallowTypeAhead: settings.disallowTypeAhead,
      disallowSelectAll: settings.disallowSelectAll,
      disabledBehavior: settings.disabledBehavior,
    }),
  );
  const isEmpty = state.collection.size === 0;
  const values: TagListRenderProps = {
    isEmpty,
    isFocused: manager.isFocused,
    isFocusWithin: manager.isFocused,
  };
  // On cells one cell between two tags reads as one run: a line leaves two, and lines stay one apart.
  const list = `flex flex-row flex-wrap ${useDrawing() === "cells" ? "gap-x-[2ch] gap-y-1" : "gap-1"}`;
  const resolved = useRenderProps({
    ...forwardedAttributes(merged),
    className: merged.className,
    style: merged.style,
    values,
    defaultClassName:
      isEmpty && merged.renderEmptyState === undefined
        ? `${list} ${EMPTY_TAG_LIST_CLASS_NAME}`
        : list,
  });
  const { children: _children, ...rest } = resolved;
  const { onRemove } = settings;
  // A selected tag takes every selected tag with it; any other goes alone.
  const remove =
    onRemove === undefined
      ? undefined
      : (key: Key): void => {
          onRemove(manager.isSelected(key) ? new Set(manager.selectedKeys) : new Set([key]));
        };
  const onKeyDown = (event: DirectKeyEvent): void => {
    const key = event.key.toLowerCase();
    const focused = manager.focusedKey;
    if (
      (key === "backspace" || key === "delete") &&
      remove !== undefined &&
      focused !== null &&
      event.modifiers.length === 0 &&
      event.target.kind !== "input" &&
      !manager.isDisabled(focused)
    ) {
      event.preventDefault();
      event.stopPropagation();
      remove(focused);
      return;
    }
    behavior.collectionProps.onKeyDown?.(event);
  };
  const tags: ReactElement[] = [];
  for (const node of state.collection) {
    if (node.type !== "item") continue;
    tags.push(
      createElement(TagRow, {
        key: node.key,
        node,
        state,
        tabStopKey: behavior.tabStopKey,
        itemRef: behavior.itemRef(node.key),
        onFocusedLayout: behavior.onFocusedLayout,
        remove,
        size: settings.size,
        removeOne: onRemove === undefined ? undefined : (key) => onRemove(new Set([key])),
      }),
    );
  }
  const rootRef = useFocusWhenEmptied(behavior.rootRef, isEmpty, manager.isFocused);
  if (isEmpty && merged.renderEmptyState !== undefined) {
    tags.push(
      createElement(
        "div",
        { key: "empty", role: "row" },
        createElement(
          "div",
          { role: "gridcell", className: EMPTY_CLASS_NAME },
          content(merged.renderEmptyState(values)),
        ),
      ),
    );
  }
  return createParent(
    "div",
    toIntrinsicProps({
      ...group.naming,
      "aria-multiselectable": settings.selectionMode === "multiple" ? true : undefined,
      ...rest,
      ...behavior.collectionProps,
      // With no tags left the group is still a Tab stop, so focus has somewhere to be.
      ...(isEmpty ? { tabIndex: 0 } : {}),
      onKeyDown,
      role: "grid",
      ref: rootRef,
    }),
    tags,
  );
}

function OwnedTagList<T>(props: { props: TagListProps<T>; group: TagGroupValue }): ReactElement {
  const settings: ListCollectionProps<T> = {
    ...props.group.props,
    items: props.props.items,
    dependencies: props.props.dependencies,
    children: props.props.children,
  };
  const state = useListCollectionState<T>(settings);
  return createElement(TagListView<T>, { props: props.props, state, group: props.group });
}

/** Arrow keys move between tags; Backspace and Delete remove them when the group has `onRemove`. */
export function TagList<T = object>(props: TagListProps<T>): ReactElement {
  const group = useContext(TagGroupContext);
  if (group === null) throw new Error("A TagList belongs inside a TagGroup");
  return createElement(OwnedTagList<T>, { props, group });
}
