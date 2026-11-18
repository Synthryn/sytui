import { useMemo, useState, type Ref, type RefObject } from "react";
import type { Key, TableState } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import {
  itemLayoutOf,
  useCollator,
  useSelectableCollection,
  type ItemLayout,
  type SelectableCollectionResult,
} from "../shared/collections/index.ts";
import { useLocale } from "../shared/i18n.ts";
import type { ListBehaviorProps } from "../shared/list-collection.ts";
import { useEvent, useHandleRef, useMergedRefs } from "../shared/utils.ts";
import { TableKeyboardDelegate, rowsOnly } from "./table-collection.ts";

export interface TableBehaviorOptions extends ListBehaviorProps {
  disabledBehavior?: "all" | "selection" | undefined;
  /** The caller's ref to the root element. */
  ref?: Ref<DirectHandle> | undefined;
  /** The row geometry when rows are not all mounted (a windowed table); default measured from the mounted rows. */
  itemLayout?: ItemLayout | undefined;
}

export interface TableBehavior {
  /** Spread on the root element. */
  collectionProps: SelectableCollectionResult["collectionProps"];
  /** The one row, cell or header Tab reaches. */
  tabStopKey: Key | null;
  /** Attach to the root element. */
  rootRef: Ref<DirectHandle> | undefined;
  /** The root element's handle once mounted. */
  root: RefObject<DirectHandle | null>;
  /** The handles of the mounted rows by key: attach `rowRef(key)` to each row element. */
  rows: ReadonlyMap<Key, DirectHandle>;
  rowRef(key: Key): Ref<DirectHandle>;
}

/** Keyboard navigation, focus and row geometry of a table over its `state`. */
export function useTableBehavior<Item extends object>(
  state: TableState<Item>,
  options: TableBehaviorOptions = {},
): TableBehavior {
  const { direction } = useLocale();
  const collator = useCollator();
  const root = useHandleRef();
  const [handles] = useState(() => new Map<Key, DirectHandle>());
  const [callbacks] = useState(() => new Map<Key, Ref<DirectHandle>>());
  const external = options.ref;
  const pageSize = useEvent(() => Math.max(1, root.current?.getRect()?.height ?? 1));
  const rootRef = useMergedRefs<DirectHandle>(root, external);
  const measured = useMemo(() => itemLayoutOf(handles, root), [handles, root]);
  const itemLayout = options.itemLayout ?? measured;
  const delegate = useMemo(
    () =>
      new TableKeyboardDelegate({
        collection: state.collection,
        disabledKeys: state.disabledKeys,
        disabledBehavior: options.disabledBehavior,
        collator,
        direction,
        itemLayout,
        getPageSize: pageSize,
      }),
    [
      state.collection,
      state.disabledKeys,
      options.disabledBehavior,
      collator,
      direction,
      itemLayout,
      pageSize,
    ],
  );
  const { collectionProps, tabStopKey } = useSelectableCollection({
    selectionManager: rowsOnly(state.selectionManager, state.collection),
    keyboardDelegate: delegate,
    autoFocus: options.autoFocus,
    shouldFocusWrap: options.shouldFocusWrap,
    escapeKeyBehavior: options.escapeKeyBehavior,
    disallowTypeAhead: options.disallowTypeAhead,
    disallowSelectAll: options.disallowSelectAll,
    orientation: "both",
    direction,
  });
  const rowRef = (key: Key): Ref<DirectHandle> => {
    const known = callbacks.get(key);
    if (known !== undefined) return known;
    const callback = (handle: DirectHandle | null): void => {
      if (handle === null) {
        handles.delete(key);
        callbacks.delete(key);
      } else {
        handles.set(key, handle);
      }
    };
    callbacks.set(key, callback);
    return callback;
  };
  return { collectionProps, tabStopKey, rootRef, root, rows: handles, rowRef };
}
