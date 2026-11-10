import type { ReactNode } from "react";
import type { Key } from "react-stately";

/** What one dragged item carries: its data by type (`{ "text/plain": "Apple" }`). In-app only: nothing reaches the clipboard. */
export type DragItem = Readonly<Record<string, string>>;

export type DropPosition = "before" | "after" | "on";

/** Between two items (`before`/`after`) or on one. */
export interface ItemDropTarget {
  type: "item";
  key: Key;
  dropPosition: DropPosition;
}

/** On the collection itself (an empty list, or past its last item). */
export interface RootDropTarget {
  type: "root";
}

export type DropTarget = ItemDropTarget | RootDropTarget;

export interface DropReorderEvent {
  /** The dragged keys of this collection, in collection order. */
  keys: ReadonlySet<Key>;
  target: ItemDropTarget;
}

export interface DropInsertEvent {
  items: readonly DragItem[];
  target: ItemDropTarget;
}

export interface DropItemEvent {
  items: readonly DragItem[];
  /** `dropPosition` is `"on"`. */
  target: ItemDropTarget;
  /** The drag started in this collection. */
  isInternal: boolean;
}

export interface DropRootEvent {
  items: readonly DragItem[];
  isInternal: boolean;
}

export interface DragEndEvent {
  keys: ReadonlySet<Key>;
  /** A drop target took the items (false when the drag was cancelled or released over nothing). */
  isDropped: boolean;
}

export interface DragAndDropOptions {
  /** Makes the collection's items draggable: the data of the dragged keys (the selection, when the grabbed item is selected). */
  getItems?: (keys: ReadonlySet<Key>) => DragItem[];
  /** A drag of this collection's own items dropped between two of its items. Without it the drop goes to `onInsert`. */
  onReorder?: (event: DropReorderEvent) => void;
  /** Items dropped between two items. */
  onInsert?: (event: DropInsertEvent) => void;
  /** Items dropped on the collection itself (it is empty, or the drop is past the last item). */
  onRootDrop?: (event: DropRootEvent) => void;
  /** Items dropped on an item. */
  onItemDrop?: (event: DropItemEvent) => void;
  /** The element shown at the drop target between items; default `DropIndicator`. */
  renderDropIndicator?: (target: DropTarget) => ReactNode;
  /** The overlay that follows the pointer during a pointer drag; default the text of the dragged item. */
  renderDragPreview?: (items: readonly DragItem[]) => ReactNode;
  /** Drag types the collection takes; default every type. */
  acceptedDragTypes?: readonly string[];
  /** Neither drags nor accepts drops. */
  isDisabled?: boolean;
  onDragStart?: (event: { keys: ReadonlySet<Key> }) => void;
  onDragEnd?: (event: DragEndEvent) => void;
}

/** What `useDragAndDrop` returns for the `dragAndDropHooks` prop of `ListBox`, `GridList`, `Tree` and `Table`. */
export interface DragAndDropHooks {
  readonly options: DragAndDropOptions;
}
