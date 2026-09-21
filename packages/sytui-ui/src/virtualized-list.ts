import {
  type VirtualList,
  type VirtualListDataSource,
  type VirtualListResult,
  type VirtualListRow,
  type VirtualListViewport,
  type VirtualListWindow,
} from "@sytui/core";
import { type ControllerInput, type SelectionController } from "@sytui/controllers";
import { type UIChild, type UICommonProps, type UIElement } from "@sytui/jsx";
import { failureSurface } from "./virtualized-list-validation.ts";
import { createVirtualizedListModel } from "./virtualized-list-state.ts";
import {
  type VirtualizedListController,
  type VirtualizedListKey,
  type VirtualizedListPartStyles,
  type VirtualizedListSelectionOptions,
} from "./virtualized-list-selection.ts";

export interface VirtualizedListRenderContext<Item> {
  readonly row: VirtualListRow<Item>;
  readonly window: VirtualListWindow<Item>;
  readonly active: boolean;
  readonly focused: boolean;
  readonly selected: boolean;
  readonly anchor: boolean;
}

/** Produces the authored content for one materialized row. */
export type VirtualizedListRenderItem<Item> = (
  item: Item,
  context: VirtualizedListRenderContext<Item>,
) => UIChild;

/** Options shared by the pure component and its stateful factory. */
export interface VirtualizedListOptions<Item>
  extends UICommonProps, VirtualizedListSelectionOptions {
  readonly source: VirtualListDataSource<Item>;
  readonly viewport: VirtualListViewport;
  readonly renderItem: VirtualizedListRenderItem<Item>;
  /** Logical rows retained on either side of the viewport. */
  readonly overscan?: number;
  /** Fixed terminal-cell height shared by every logical row. */
  readonly rowHeight?: number;
  /** Optional stable-ID selection controller. */
  readonly selectionController?: SelectionController;
  /** Controlled selection identity fields. */
  readonly activeId?: VirtualizedListKey | null;
  readonly focusedId?: VirtualizedListKey | null;
  readonly selectedId?: VirtualizedListKey | null;
  readonly selectedIds?: readonly VirtualizedListKey[];
  readonly selectionAnchorId?: VirtualizedListKey | null;
  readonly partStyles?: VirtualizedListPartStyles;
  readonly label?: string;
  readonly emptyLabel?: string;
  /** Optional caller-owned controller for keyboard and pointer dispatch. */
  readonly controller?: VirtualizedListController;
}

/** State and operations retained by a virtualized surface between renders. */
export interface VirtualizedListModel<Item> {
  readonly list: VirtualList<Item>;
  readonly controller: VirtualizedListController | undefined;
  readonly selectionController: SelectionController | undefined;
  materialize(): VirtualListResult<VirtualListWindow<Item>>;
  render(): UIElement;
  scrollTo(offset: number): VirtualListResult<VirtualListWindow<Item>>;
  scrollBy(delta: number): VirtualListResult<VirtualListWindow<Item>>;
  dispatch(input: ControllerInput): VirtualListResult<VirtualListWindow<Item>>;
  resize(viewport: VirtualListViewport): VirtualListResult<VirtualListWindow<Item>>;
  update(source: VirtualListDataSource<Item>): VirtualListResult<VirtualListWindow<Item>>;
}

/** Creates a retained virtualized list model for repeated scroll/resize renders. */
export function createVirtualizedList<Item>(
  options: VirtualizedListOptions<Item>,
): VirtualizedListModel<Item> {
  return createVirtualizedListModel(options);
}

/**
 * Renders only the bounded materialized window of a keyed source.
 *
 * The component is intentionally pure at the authoring boundary: callers that
 * need to retain cache state use `createVirtualizedList`, while a one-shot
 * render can use this factory directly.
 */
export function VirtualizedList<Item>(options: VirtualizedListOptions<Item>): UIElement {
  try {
    return createVirtualizedList(options).render();
  } catch (cause: unknown) {
    return failureSurface(options, cause);
  }
}

export type {
  VirtualListDataSource,
  VirtualListResult,
  VirtualListRow,
  VirtualListViewport,
  VirtualListWindow,
};
export type {
  VirtualizedListController,
  VirtualizedListKey,
  VirtualizedListPartStyles,
  VirtualizedListSelectionState,
} from "./virtualized-list-selection.ts";
