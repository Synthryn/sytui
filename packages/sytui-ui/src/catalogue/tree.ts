import type { CatalogueComponent, TreePartStyles } from "../component-types.ts";
import {
  ScrollArea as NativeScrollArea,
  type UICommonProps,
  type UIChild,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import type { OutlineController, TreeController, TreeLoadState } from "@sytui/controllers";
import {
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
} from "../component-helpers.ts";
import { applyPartStyle, cleanProps, collectionItemKeys } from "../component-utils.ts";
import { Text } from "../controls.ts";
import { mergeUIClassName } from "../theme.ts";
import {
  boundedCount,
  defaultActiveId,
  flattenControlledTree,
  windowUncontrolledTree,
} from "./tree-model.ts";
import { treeActiveScrollOffset, treeItem, treeSemantics } from "./tree-render.ts";
import { sameTreeShape } from "./tree-validation.ts";

export type { TreePartStyles } from "../component-types.ts";

export interface TreeItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  /** Optional cell-safe content placed between disclosure and label. */
  readonly icon?: UIChild;
  readonly children?: readonly TreeItem[];
  readonly hasChildren?: boolean;
  readonly expanded?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly state?: TreeItemState;
  readonly loadState?: TreeLoadState;
  readonly loading?: boolean;
  readonly error?: string;
  readonly commandId?: string;
  readonly toggleCommandId?: string;
  readonly expandCommandId?: string;
  readonly collapseCommandId?: string;
}

export type TreeItemState =
  | TreeLoadState
  | Readonly<{
      readonly kind: TreeLoadState;
      readonly message?: string;
    }>;

export interface TreeProps extends UICommonProps {
  readonly items: readonly TreeItem[];
  readonly label?: string;
  readonly selectedId?: UIKey;
  readonly selectedIds?: readonly UIKey[];
  readonly emptyLabel?: string;
  readonly selectCommandId?: string;
  readonly toggleCommandId?: string;
  readonly maxVisibleItems?: number;
  readonly partStyles?: TreePartStyles;
  /** Optional headless tree state used when the nested item identity matches. */
  readonly controller?: TreeController | OutlineController;
}

/** A controlled, flattened tree projection with explicit expand/select routes. */
export const Tree: CatalogueComponent<TreeProps> = (props: TreeProps): UIElement => {
  const {
    children,
    items,
    label = "tree",
    selectedId,
    selectedIds,
    emptyLabel = "no items",
    selectCommandId = "tree.select",
    toggleCommandId = "tree.toggle",
    maxVisibleItems,
    className: sourceClassName,
    partStyles,
    controller,
    bindings,
    ...rest
  } = props;
  const maximum = boundedCount(maxVisibleItems);
  const controlled =
    controller === undefined || !sameTreeShape(items, controller.snapshot.items)
      ? undefined
      : controller.snapshot;
  const visible =
    controlled === undefined
      ? windowUncontrolledTree(items, selectedId, selectedIds, maximum)
      : flattenControlledTree(items, controlled, maximum);
  const activeId = controlled?.activeId ?? defaultActiveId(visible);
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const surfaceDisabled =
    rootStyle?.interaction?.disabled === true ||
    visible.every((entry) => entry.item.disabled === true);
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const itemKeys = collectionItemKeys(visible.map((entry) => entry.item.id));
  const rows =
    visible.length === 0
      ? [applyPartStyle(Text({ text: emptyLabel, tone: "muted" }), partStyles?.empty)]
      : visible.map((entry, index) =>
          treeItem(
            entry,
            rest.id,
            index,
            itemKeys[index],
            selectCommandId,
            toggleCommandId,
            partStyles,
            activeId === String(entry.item.id),
            controlled !== undefined && activeId === String(entry.item.id),
            activeId === String(entry.item.id),
            surfaceDisabled,
            activeId === String(entry.item.id) ? routedBindings : undefined,
          ),
        );
  const activeVisibleIndex = visible.findIndex((entry) => activeId === String(entry.item.id));
  const scrollOffset = treeActiveScrollOffset(
    visible,
    activeVisibleIndex,
    maximum,
    maxVisibleItems !== undefined,
  );
  return NativeScrollArea(
    cleanProps({
      ...rest,
      className: mergeUIClassName(sourceClassName, partStyles?.root?.className),
      children: children === undefined ? rows : [...rows, children],
      label,
      offsetRow: scrollOffset,
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(rest.style, {
            direction: "column",
            width: rest.style?.layout?.width ?? fraction(1),
            overflow: "scroll",
          }),
          partStyles?.root?.style,
        ),
        { disabled: surfaceDisabled, focusable: false },
      ),
      semantics: treeSemantics(
        rest.semantics,
        rest.id,
        label,
        emptyLabel,
        visible,
        surfaceDisabled,
      ),
    }),
  );
};
