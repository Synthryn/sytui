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
import { getFocused } from "../../direct-focus.ts";
import { ButtonContext } from "../button/button.ts";
import type { CollectionSourceProps } from "../shared/collections/index.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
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
import { DEFAULT_SLOT, provide, Provider } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { useHandleRef, useMergedRefs } from "../shared/utils.ts";
import { TagGroupContext, type TagGroupValue } from "./tag-group.ts";
import { TAG_CLASS_NAME, type TagProps } from "./tag.ts";
import { focusRing, useControl, type ControlSize } from "../shared/control.ts";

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

const TAG_LIST_CLASS_NAME = "flex flex-row flex-wrap gap-1";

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
  const { direction, locale } = useLocale();
  const tagProps = propsOf<TagProps>(node);
  const row = useRef<DirectHandle | null>(null);
  const ref = useMergedRefs<DirectHandle>(row, props.itemRef);
  const control = useControl(props.size);
  // A pill's ring on cells lies on its own fill, so over the primary of a selected tag it takes the label's colour.
  const selectedRing =
    control.drawing === "cells"
      ? " data-[selected]:data-[focus-visible]:ring-primary-foreground"
      : "";
  const item = useListItem({
    manager: state.selectionManager,
    node,
    props: tagProps,
    isTabStop: props.tabStopKey === node.key,
    ref,
    onFocusedLayout: props.onFocusedLayout,
    // Focus already on the remove button stays there.
    focus: () => {
      if (!isWithin(getFocused(), row.current)) row.current?.focus();
    },
    defaultClassName: mirrorRow(
      `${TAG_CLASS_NAME} ${focusRing(control)} ${control.box.replace(` ${control.radius}`, "")} ${control.padding} rounded-full${selectedRing}`,
      direction,
    ),
  });
  const { children, ...resolved } = item.resolved;
  const { remove } = props;
  const label = `${tagString(locale, "remove")} ${node.textValue}`.trim();
  const buttons = provide(ButtonContext, {
    slots: {
      [DEFAULT_SLOT]: { variant: "quiet", size: "small", excludeFromTabOrder: true },
      remove: {
        variant: "quiet",
        size: "small",
        // The tag's own padding and gap already space the sign.
        className: "px-0",
        excludeFromTabOrder: true,
        "aria-label": label,
        isDisabled: item.values.isDisabled || remove === undefined,
        onPress: () => props.removeOne?.(node.key),
      },
    },
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...item.hostProps,
      "aria-label": tagProps["aria-label"] ?? (node.textValue || undefined),
      "aria-selected":
        state.selectionManager.selectionMode === "none" ? undefined : item.values.isSelected,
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
    createElement(
      "div",
      { role: "gridcell", className: mirrorRow(TAG_CELL_CLASS_NAME, direction) },
      createElement(Provider, { values: [buttons] }, content(children)),
    ),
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
  const { direction } = useLocale();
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
  const resolved = useRenderProps({
    ...forwardedAttributes(merged),
    className: merged.className,
    style: merged.style,
    values,
    defaultClassName: mirrorRow(TAG_LIST_CLASS_NAME, direction),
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
        createElement("div", { role: "gridcell" }, content(merged.renderEmptyState(values))),
      ),
    );
  }
  return createElement(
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
    ...tags,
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
