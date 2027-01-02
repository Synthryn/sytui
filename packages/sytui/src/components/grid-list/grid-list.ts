import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  Fragment,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
  useContext,
} from "react";
import type { Key, ListState, Node } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import type { DirectKeyEvent } from "../../direct-event-types.ts";
import { focusNext, focusPrevious, getFocused } from "../../direct-focus.ts";
import { ButtonContext } from "../button/button.ts";
import { CheckboxContext } from "../checkbox/checkbox.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  content,
  isWithin,
  propsOf,
  useListBehavior,
  useListDnd,
  useListCollectionState,
  useListItem,
  type ListBehaviorProps,
  type ListCollectionProps,
} from "../shared/list-collection.ts";
import { dragNodes, type CollectionDnd, type DragAndDropHooks } from "../shared/dnd/index.ts";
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
import { EMPTY_CLASS_NAME } from "../shared/row.ts";
import { useMergedRefs } from "../shared/utils.ts";
import { useCardPadding } from "../shared/spacing.ts";
import { GRID_LIST_ITEM_CLASS_NAME, type GridListItemProps } from "./grid-list-item.ts";
import { itemPosition } from "../shared/collections/positions.ts";
import { VirtualFocusContext } from "../shared/collections/virtual-focus.ts";
import { useRowClassName } from "../shared/lost-fills.ts";
import { createParent } from "../shared/create-parent.ts";

export interface GridListRenderProps extends RenderValues {
  /** The list has no items. */
  isEmpty: boolean;
  /** A drag would drop on the list itself. */
  isDropTarget: boolean;
  /** Focus is on one of the rows or something inside one. */
  isFocused: boolean;
  isFocusWithin: boolean;
}

export interface GridListProps<T = object> extends ListCollectionProps<T>, ListBehaviorProps {
  id?: string;
  /** Runs with the key of a row that is pressed (or Enter) when it has an action rather than a selection. */
  onAction?: (key: Key) => void;
  /** Drag and drop of the rows from `useDragAndDrop`. */
  dragAndDropHooks?: DragAndDropHooks;
  /** What to show while there are no items. */
  renderEmptyState?: (values: GridListRenderProps) => ReactNode;
  className?: ClassNameProp<GridListRenderProps>;
  style?: StyleProp<GridListRenderProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

const GRID_LIST_CLASS_NAME = "flex flex-col min-w-[20ch] rounded-lg bg-card overflow-hidden";

/** The cell holding a row's content. */
const GRID_CELL_CLASS_NAME = "flex flex-row items-center gap-1";

const gridListString = defineStrings("gridList", {
  en: { select: "Select" },
  de: { select: "Auswählen" },
  ja: { select: "選択" },
  he: { select: "בחר" },
});

function GridListRow(props: {
  node: Node<unknown>;
  state: ListState<unknown>;
  tabStopKey: Key | null;
  onAction: ((key: Key) => void) | undefined;
  itemRef: Ref<DirectHandle>;
  onFocusedLayout: () => void;
  dnd: CollectionDnd;
}): ReactElement {
  const { node, state, dnd } = props;
  const manager = state.selectionManager;
  const { locale } = useLocale();
  const itemProps = propsOf<GridListItemProps>(node);
  const row = useRef<DirectHandle | null>(null);
  const ref = useMergedRefs<DirectHandle>(row, props.itemRef);
  const item = useListItem({
    manager,
    node,
    props: itemProps,
    isTabStop: props.tabStopKey === node.key,
    onAction: props.onAction,
    ref,
    onFocusedLayout: props.onFocusedLayout,
    // Focus already inside the row (a button or the checkbox) stays where it is.
    focus: () => {
      if (!isWithin(getFocused(row.current), row.current)) row.current?.focus();
    },
    defaultClassName: useRowClassName(GRID_LIST_ITEM_CLASS_NAME),
    dnd: dnd.enabled
      ? {
          hostProps: dnd.itemProps(node.key),
          isDragging: dnd.isDragging(node.key),
          isDropTarget: dnd.isDropOn(node.key),
        }
      : undefined,
  });
  const { children, ...resolved } = item.resolved;
  const { isDisabled } = item.values;
  const name = itemProps["aria-label"] ?? (node.textValue || undefined);
  const contexts = [
    provide(CheckboxContext, {
      slots: {
        [DEFAULT_SLOT]: {},
        selection: {
          isSelected: item.values.isSelected,
          isDisabled: isDisabled || !item.values.allowsSelection,
          excludeFromTabOrder: true,
          "aria-label": `${gridListString(locale, "select")} ${node.textValue}`.trim(),
          onChange: () => manager.toggleSelection(node.key),
        },
      },
    }),
    // The row is the one Tab stop: its buttons are reached with Left and Right.
    provide(ButtonContext, {
      slots: {
        [DEFAULT_SLOT]: { size: "small", excludeFromTabOrder: true },
        drag: {
          ...dnd.dragButtonProps(node.key),
          variant: "quiet",
          className: "self-center",
          size: "small",
          excludeFromTabOrder: true,
        },
      },
    }),
  ];
  return createElement(
    "div",
    toIntrinsicProps({
      ...item.hostProps,
      "aria-label": name,
      "aria-selected": manager.selectionMode === "none" ? undefined : item.values.isSelected,
      ...itemPosition(state.collection, node.key),
      ...resolved,
      // Focus inside the row (a click on its button) makes it the collection's focused row.
      onFocusWithin: () => {
        if (manager.focusedKey !== node.key) manager.setFocusedKey(node.key);
      },
      role: "row",
      ref: item.ref,
    }),
    createElement(
      "div",
      // Named like its row: the text of its buttons is theirs, not the cell's.
      { role: "gridcell", "aria-label": name, className: GRID_CELL_CLASS_NAME },
      createElement(Provider, { values: contexts }, content(children)),
    ),
  );
}

function GridListView<T>(props: { props: GridListProps<T>; state: ListState<T> }): ReactElement {
  const { props: merged, state } = props;
  const { direction } = useLocale();
  const cardPadding = useCardPadding();
  const manager = state.selectionManager;
  const behavior = useListBehavior(
    state,
    omitUndefined({
      autoFocus: merged.autoFocus,
      shouldFocusWrap: merged.shouldFocusWrap,
      escapeKeyBehavior: merged.escapeKeyBehavior,
      disallowTypeAhead: merged.disallowTypeAhead,
      disallowSelectAll: merged.disallowSelectAll,
      disabledBehavior: merged.disabledBehavior,
      ref: merged.ref,
    }),
  );
  const isEmpty = state.collection.size === 0;
  const driver = useContext(VirtualFocusContext);
  const dnd = useListDnd(state, behavior, {
    hooks: merged.dragAndDropHooks,
    label: merged["aria-label"],
    hasAction: merged.onAction !== undefined,
  });
  const values: GridListRenderProps = {
    isEmpty,
    isDropTarget: dnd.target?.type === "root",
    isFocused: manager.isFocused,
    isFocusWithin: manager.isFocused,
  };
  const resolved = useRenderProps({
    ...forwardedAttributes(merged),
    className: merged.className,
    style: merged.style,
    values,
    defaultClassName: `${GRID_LIST_CLASS_NAME}${cardPadding}`,
  });
  const { children: _children, ...rest } = resolved;
  // Left and Right walk the focused row's own focusable content, mirrored in right-to-left.
  const onKeyDown = (event: DirectKeyEvent): void => {
    const key = event.key.toLowerCase();
    const focusedRow =
      manager.focusedKey === null ? undefined : behavior.items.get(manager.focusedKey);
    if (
      (key === "arrowleft" || key === "arrowright") &&
      event.modifiers.length === 0 &&
      event.target.kind !== "input" &&
      focusedRow !== undefined &&
      isWithin(getFocused(focusedRow), focusedRow)
    ) {
      event.preventDefault();
      event.stopPropagation();
      if ((key === "arrowright") === (direction === "ltr")) focusNext(focusedRow);
      else focusPrevious(focusedRow);
      return;
    }
    behavior.collectionProps.onKeyDown?.(event);
  };
  const rows: ReactNode[] = [];
  for (const node of state.collection) {
    if (node.type !== "item") continue;
    const row = createElement(GridListRow, {
      key: node.key,
      node,
      state,
      tabStopKey: behavior.tabStopKey,
      onAction: merged.onAction,
      itemRef: behavior.itemRef(node.key),
      onFocusedLayout: behavior.onFocusedLayout,
      dnd,
    });
    rows.push(
      dnd.enabled
        ? createElement(
            Fragment,
            { key: node.key },
            dnd.indicator(node.key, "before"),
            row,
            dnd.indicator(node.key, "after"),
          )
        : row,
    );
  }
  if (isEmpty && merged.renderEmptyState !== undefined) {
    rows.push(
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
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-multiselectable": merged.selectionMode === "multiple" ? true : undefined,
      ...rest,
      ...behavior.collectionProps,
      // With no rows the list is still a Tab stop, as in a browser; not one driven from a field.
      ...(isEmpty && driver === null ? { tabIndex: 0 } : {}),
      onKeyDown,
      role: "grid",
      ref: behavior.rootRef,
    }),
    [...rows, ...dragNodes(dnd)],
  );
}

/**
 * A list of rows that can hold focusable content. Tab reaches one row; Up, Down, Home, End,
 * PageUp, PageDown and typing move between rows, Left and Right between a row and the buttons
 * and checkbox inside it. Space or a press selects per `selectionMode` and `selectionBehavior`;
 * Enter or a press runs `onAction`.
 */
export function GridList<T = object>(props: GridListProps<T>): ReactElement {
  const state = useListCollectionState<T>(props);
  return createElement(GridListView<T>, { props, state });
}
