import type { CatalogueComponent, TreePartStyles } from "../component-types.ts";
import {
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import type {
  OutlineController,
  OutlineSnapshot,
  TreeController,
  TreeLoadState,
  TreeSnapshot,
} from "@sytui/controllers";
import { createActionBinding } from "../actions.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
} from "../component-helpers.ts";
import {
  applyPartStyle,
  applyPartStyleToChild,
  cleanProps,
  collectionActionId,
  collectionItemKeys,
  sameKey,
  scopedNodeId,
  scopedView,
} from "../component-utils.ts";
import { boundedCompositeCount, compositeWindowRange } from "../composite-window.ts";
import { Text } from "../controls.ts";
import { boundedCompositeActiveOffset } from "../scroll-area.ts";
import { mergeUIClassName } from "../theme.ts";

export type { TreePartStyles } from "../component-types.ts";

const MAX_TREE_SCAN = 65_536;
const MAX_TREE_DEPTH = 64;
const MAX_TREE_INDENT_COLUMNS = 16;
const TREE_TYPEAHEAD_KEYS = Object.freeze(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    .split("")
    .filter((key) => key.toLowerCase() !== "j" && key.toLowerCase() !== "k")
    .map((key) => ({ keys: [key] })),
);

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

interface VisibleTreeItem {
  readonly item: TreeItem;
  readonly depth: number;
  readonly selected: boolean;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly state: TreeLoadState;
  readonly error: string | null;
}

function windowUncontrolledTree(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
  maximum: number,
): readonly VisibleTreeItem[] {
  return flattenTreeWindow(items, selectedId, selectedIds, maximum);
}

function flattenTreeWindow(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
  maximum: number,
): readonly VisibleTreeItem[] {
  const flatWindow = flattenFlatTreeWindow(items, selectedId, selectedIds, maximum);
  if (flatWindow !== undefined) return flatWindow;
  const firstWindow: VisibleTreeItem[] = [];
  const recentBefore: VisibleTreeItem[] = [];
  const window: VisibleTreeItem[] = [];
  let firstEnabledWindow: VisibleTreeItem[] | undefined;
  let firstEnabledEarlier: readonly VisibleTreeItem[] = [];
  const visitedIds = new Set<string>();
  const beforeCount = Math.floor((maximum - 1) / 2);
  let selectedFound = false;
  let scanned = 0;

  const visit = (item: TreeItem, depth: number, ancestors: ReadonlySet<TreeItem>): boolean => {
    if (
      scanned >= MAX_TREE_SCAN ||
      depth > MAX_TREE_DEPTH ||
      visitedIds.has(String(item.id)) ||
      ancestors.has(item)
    ) {
      return false;
    }
    scanned += 1;
    visitedIds.add(String(item.id));
    const hasChildren =
      item.hasChildren === true || (item.children !== undefined && item.children.length > 0);
    const expanded = hasChildren && item.expanded === true;
    const selected = item.disabled !== true && isSelected(item, selectedId, selectedIds);
    const entry = {
      item,
      depth,
      selected,
      hasChildren,
      expanded,
      state: itemState(item, hasChildren),
      error: itemError(item),
    };

    if (firstWindow.length < maximum) firstWindow.push(entry);
    if (!selectedFound && selected) {
      selectedFound = true;
      window.push(...trailingEntries(recentBefore, beforeCount), entry);
    } else if (selectedFound && window.length < maximum) {
      window.push(entry);
    } else if (!selectedFound) {
      if (firstEnabledWindow !== undefined) {
        if (firstEnabledWindow.length < maximum) firstEnabledWindow.push(entry);
      } else if (!entry.item.disabled) {
        firstEnabledEarlier = recentBefore.slice(0, Math.max(0, recentBefore.length - beforeCount));
        firstEnabledWindow = [...trailingEntries(recentBefore, beforeCount), entry];
      }
      recentBefore.push(entry);
      if (recentBefore.length >= maximum) recentBefore.shift();
    }

    if (selectedFound && window.length >= maximum) return true;
    if (!expanded || item.children === undefined) return false;
    const nextAncestors = new Set<TreeItem>(ancestors);
    nextAncestors.add(item);
    for (const child of item.children) {
      if (visit(child, depth + 1, nextAncestors)) return true;
    }
    return false;
  };

  for (const item of items) {
    if (visit(item, 0, new Set<TreeItem>())) break;
  }

  if (selectedFound && window.length < maximum) {
    const missing = maximum - window.length;
    const earlier = recentBefore.slice(0, Math.max(0, recentBefore.length - beforeCount));
    window.unshift(...earlier.slice(-missing));
  }
  if (selectedFound) return window;
  if (firstEnabledWindow !== undefined) {
    const missing = maximum - firstEnabledWindow.length;
    if (missing > 0) {
      firstEnabledWindow.unshift(...firstEnabledEarlier.slice(-missing));
    }
    return firstEnabledWindow;
  }
  return firstWindow;
}

/**
 * Flat trees are common for file and process lists. Resolve their active
 * window by index instead of walking every preceding item, while retaining
 * the guarded recursive path for expanded/cyclic input.
 */
function flattenFlatTreeWindow(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
  maximum: number,
): readonly VisibleTreeItem[] | undefined {
  for (const item of items) {
    if (item.children !== undefined && item.children.length > 0) return undefined;
  }
  const selectedIndex = flatActiveIndex(items, selectedId, selectedIds);
  const range = compositeWindowRange(items.length, selectedIndex, maximum);
  const visible = items.slice(range.start, range.end);
  const ids = new Set<string>();
  for (const item of visible) {
    const id = String(item.id);
    if (ids.has(id)) return undefined;
    ids.add(id);
  }
  return visible.map((item) => ({
    item,
    depth: 0,
    selected: item.disabled !== true && isSelected(item, selectedId, selectedIds),
    hasChildren: item.hasChildren === true,
    expanded: false,
    state: itemState(item, item.hasChildren === true),
    error: itemError(item),
  }));
}

function flatActiveIndex(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
): number {
  const selected = items.findIndex(
    (item) => item.disabled !== true && isSelected(item, selectedId, selectedIds),
  );
  if (selected >= 0) return selected;
  return items.findIndex((item) => item.disabled !== true);
}

function treeActiveScrollOffset(
  visible: readonly VisibleTreeItem[],
  activeIndex: number,
  maximum: number,
  revealWhenAllMaterialized: boolean,
): number {
  return boundedCompositeActiveOffset(
    visible.length,
    0,
    Math.min(visible.length, maximum),
    activeIndex,
    (index): number => (visible[index]?.item.description === undefined ? 1 : 2),
    0,
    revealWhenAllMaterialized || visible.length >= maximum,
  );
}

function treeItem(
  entry: VisibleTreeItem,
  treeId: UIKey | undefined,
  index: number,
  itemKey: UIKey | undefined,
  selectCommandId: string,
  defaultToggleCommandId: string,
  partStyles: TreePartStyles | undefined,
  focusable: boolean,
  structuralNavigation: boolean,
  linearNavigation: boolean,
  surfaceDisabled: boolean,
  additionalBindings: readonly ReturnType<typeof createActionBinding>[] | undefined,
): UIElement {
  const { item, depth, selected, hasChildren, expanded, state, error } = entry;
  const disabled = surfaceDisabled || item.disabled === true;
  const marker =
    state === "loading"
      ? "~"
      : state === "error"
        ? "!"
        : hasChildren
          ? expanded
            ? "v"
            : ">"
          : " ";
  const prefix = `${"  ".repeat(Math.min(depth, Math.floor(MAX_TREE_INDENT_COLUMNS / 2)))}${marker} `;
  const bindings = [
    ...(additionalBindings ?? []),
    createActionBinding({
      actionId: collectionActionId(treeId, "tree-item", itemKey, index),
      commandId: item.commandId ?? selectCommandId,
      title: `select ${item.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
    ...(hasChildren
      ? [
          createActionBinding({
            actionId: collectionActionId(treeId, "tree-item", itemKey, index, "toggle"),
            commandId: item.toggleCommandId ?? defaultToggleCommandId,
            title: `${expanded ? "collapse" : "expand"} ${item.label}`,
            disabled,
            keyboardRoutes: [],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          }),
          ...(structuralNavigation
            ? []
            : treeExpansionBindings(item, disabled, treeId, itemKey, index)),
        ]
      : []),
    ...(structuralNavigation
      ? treeNavigationBindings(disabled)
      : linearNavigation
        ? treeLinearNavigationBindings(disabled)
        : []),
  ];
  const nodeStyle = mergeUIStyle(
    mergeLayout(undefined, {
      direction: "column",
      height: cells(entry.item.description === undefined ? 1 : 2),
      overflow: "clip",
    }),
    partStyles?.node?.style,
  );
  return scopedView(
    cleanProps({
      label: item.label,
      ...(partStyles?.node?.className === undefined
        ? {}
        : { className: partStyles.node.className }),
      children: treeItemChildren(item, prefix, marker, depth, partStyles),
      style: mergeInteraction(nodeStyle, {
        disabled,
        focusable: focusable && !disabled,
      }),
      semantics: {
        ...withRelationships(undefined, treeId === undefined ? [] : [treeId]),
        role: "treeitem",
        name: item.label,
        ...(item.description === undefined ? {} : { description: item.description }),
        value: `depth ${String(depth)}`,
        state: { disabled, selected, expanded: hasChildren ? expanded : null },
        ...(state === "loading" || state === "error"
          ? { description: error ?? `${state} tree item` }
          : {}),
      },
      bindings,
    }),
    treeId,
    "tree-item",
    itemKey,
    index,
  );
}

function treeItemChildren(
  item: TreeItem,
  prefix: string,
  marker: string,
  depth: number,
  partStyles: TreePartStyles | undefined,
): readonly UIChild[] {
  if (partStyles === undefined && item.icon === undefined) {
    return [
      Text({ text: `${prefix}${item.label}` }),
      ...(item.description === undefined ? [] : [Text({ text: item.description, tone: "muted" })]),
    ];
  }
  const indent = applyPartStyle(
    Text({ text: "  ".repeat(Math.min(depth, Math.floor(MAX_TREE_INDENT_COLUMNS / 2))) }),
    partStyles?.indent,
  );
  const disclosure = applyPartStyle(Text({ text: marker }), partStyles?.disclosure);
  const icon =
    item.icon === undefined
      ? partStyles?.icon === undefined
        ? undefined
        : applyPartStyle(Text({ text: "" }), partStyles.icon)
      : applyPartStyleToChild(item.icon, partStyles?.icon);
  const label = applyPartStyle(Text({ text: item.label }), partStyles?.label);
  return [
    NativeView(
      cleanProps({
        children: [
          indent,
          disclosure,
          Text({ text: " " }),
          ...(icon === undefined ? [] : [icon]),
          label,
        ],
        style: mergeLayout(undefined, { direction: "row", height: cells(1), overflow: "clip" }),
      }),
    ),
    ...(item.description === undefined ? [] : [Text({ text: item.description, tone: "muted" })]),
  ];
}

function treeExpansionBindings(
  item: TreeItem,
  disabled: boolean,
  treeId: UIKey | undefined,
  itemKey: UIKey | undefined,
  index: number,
): readonly ReturnType<typeof createActionBinding>[] {
  return [
    createActionBinding({
      actionId: collectionActionId(treeId, "tree-item", itemKey, index, "collapse"),
      commandId: item.collapseCommandId ?? "tree.collapse",
      title: `collapse ${item.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowLeft"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      actionId: collectionActionId(treeId, "tree-item", itemKey, index, "expand"),
      commandId: item.expandCommandId ?? "tree.expand",
      title: `expand ${item.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowRight"] }],
      pointerRoutes: [],
    }),
  ];
}

function treeNavigationBindings(
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  return [
    ...treeLinearNavigationBindings(disabled),
    createActionBinding({
      commandId: "tree.parent",
      title: "parent tree item",
      disabled,
      keyboardRoutes: [{ keys: ["ArrowLeft"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.child",
      title: "child tree item",
      disabled,
      keyboardRoutes: [{ keys: ["ArrowRight"] }],
      pointerRoutes: [],
    }),
  ];
}

function treeLinearNavigationBindings(
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  return [
    createActionBinding({
      commandId: "tree.typeahead",
      title: "find tree item",
      disabled,
      keyboardRoutes: TREE_TYPEAHEAD_KEYS,
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.scroll",
      title: "scroll tree",
      disabled,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
    createActionBinding({
      commandId: "tree.previous",
      title: "previous tree item",
      disabled,
      keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }, { keys: ["Shift+ArrowUp"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.next",
      title: "next tree item",
      disabled,
      keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }, { keys: ["Shift+ArrowDown"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.first",
      title: "first tree item",
      disabled,
      keyboardRoutes: [{ keys: ["Home"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "tree.last",
      title: "last tree item",
      disabled,
      keyboardRoutes: [{ keys: ["End"] }],
      pointerRoutes: [],
    }),
  ];
}

function treeSemantics(
  source: UISemantics | undefined,
  treeId: UIKey | undefined,
  label: string,
  emptyLabel: string,
  visible: readonly VisibleTreeItem[],
  disabled: boolean,
): UISemantics {
  const visibleCount = visible.length;
  return {
    ...withRelationships(
      source,
      visible
        .map((entry, index) => scopedNodeId(treeId, "tree-item", entry.item.id, index))
        .filter((id): id is NonNullable<typeof id> => id !== undefined),
    ),
    role: "tree",
    name: source?.name ?? label,
    value:
      source?.value ?? (visibleCount === 0 ? emptyLabel : `${String(visibleCount)} visible items`),
    ...(disabled ? { state: { ...source?.state, disabled: true } } : {}),
  };
}

function flattenControlledTree(
  items: readonly TreeItem[],
  snapshot: TreeSnapshot | OutlineSnapshot,
  maximum: number,
): readonly VisibleTreeItem[] {
  const activeIndex =
    snapshot.activeId === null
      ? -1
      : snapshot.visibleItems.findIndex((entry) => entry.id === snapshot.activeId);
  const start =
    activeIndex < maximum
      ? 0
      : Math.min(activeIndex - maximum + 1, snapshot.visibleItems.length - maximum);
  const end = Math.min(snapshot.visibleItems.length, start + maximum);
  const requestedIds = new Set<string>();
  for (let index = start; index < end; index += 1) {
    const entry = snapshot.visibleItems[index];
    if (entry !== undefined) requestedIds.add(entry.id);
  }
  const byId = new Map<string, TreeItem>();
  collectTreeItems(items, byId, requestedIds, new Set<TreeItem>(), 0, { remaining: MAX_TREE_SCAN });
  const visible: VisibleTreeItem[] = [];
  for (let index = start; index < end; index += 1) {
    const entry = snapshot.visibleItems[index];
    if (entry === undefined) continue;
    const item = byId.get(entry.id);
    if (item === undefined) return windowUncontrolledTree(items, undefined, undefined, maximum);
    visible.push({
      item: {
        ...item,
        label: entry.label,
        hasChildren: entry.hasChildren,
        expanded: entry.expanded,
        selected: entry.selected,
        disabled: entry.disabled,
        state: entry.state,
        loadState: entry.loadState,
        ...(entry.error === null ? {} : { error: entry.error }),
      },
      depth: entry.depth,
      selected: entry.selected,
      hasChildren: entry.hasChildren,
      expanded: entry.expanded,
      state: entry.state,
      error: entry.error,
    });
  }
  return visible;
}

function collectTreeItems(
  items: readonly TreeItem[],
  byId: Map<string, TreeItem>,
  requestedIds: ReadonlySet<string>,
  ancestors: ReadonlySet<TreeItem> = new Set<TreeItem>(),
  depth = 0,
  budget: TreeScanBudget = { remaining: MAX_TREE_SCAN },
): void {
  if (depth > MAX_TREE_DEPTH || byId.size >= requestedIds.size || budget.remaining <= 0) return;
  for (const item of items) {
    if (ancestors.has(item) || budget.remaining <= 0) continue;
    budget.remaining -= 1;
    const id = String(item.id);
    if (requestedIds.has(id)) byId.set(id, item);
    if (item.children !== undefined) {
      const nextAncestors = new Set<TreeItem>(ancestors);
      nextAncestors.add(item);
      collectTreeItems(item.children, byId, requestedIds, nextAncestors, depth + 1, budget);
      if (byId.size >= requestedIds.size) return;
    }
  }
}

function defaultActiveId(visible: readonly VisibleTreeItem[]): string | undefined {
  return (
    visible.find((entry) => entry.selected && entry.item.disabled !== true)?.item.id?.toString() ??
    visible.find((entry) => entry.item.disabled !== true)?.item.id?.toString()
  );
}

function isSelected(
  item: TreeItem,
  selectedId: UIKey | undefined,
  selectedIds: readonly UIKey[] | undefined,
): boolean {
  if (selectedIds !== undefined) return selectedIds.some((id) => sameKey(item.id, id));
  return selectedId === undefined ? item.selected === true : sameKey(item.id, selectedId);
}

function itemState(item: TreeItem, hasChildren: boolean): TreeLoadState {
  if (item.loading === true) return "loading";
  if (item.state !== undefined)
    return typeof item.state === "string" ? item.state : item.state.kind;
  if (item.loadState !== undefined) return item.loadState;
  if (item.error !== undefined) return "error";
  return hasChildren && item.children === undefined ? "unloaded" : "ready";
}

function itemError(item: TreeItem): string | null {
  if (item.error !== undefined) return item.error;
  if (item.state !== undefined && typeof item.state !== "string" && item.state.kind === "error") {
    return item.state.message ?? "unable to load tree item";
  }
  return item.loadState === "error" ? "unable to load tree item" : null;
}

function sameTreeShape(
  left: readonly TreeItem[],
  right: TreeSnapshot["items"],
  leftAncestors: ReadonlySet<TreeItem> = new Set<TreeItem>(),
  rightAncestors: ReadonlySet<TreeSnapshot["items"][number]> = new Set<
    TreeSnapshot["items"][number]
  >(),
  depth = 0,
  budget: TreeScanBudget = { remaining: MAX_TREE_SCAN },
): boolean {
  if (depth > MAX_TREE_DEPTH || left.length !== right.length || budget.remaining <= 0) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (budget.remaining <= 0) return false;
    budget.remaining -= 1;
    const leftItem = left[index];
    const rightItem = right[index];
    if (leftItem === undefined || rightItem === undefined || !sameKey(leftItem.id, rightItem.id)) {
      return false;
    }
    if (leftAncestors.has(leftItem) || rightAncestors.has(rightItem)) return false;
    const leftChildren = leftItem.children;
    const rightChildren = rightItem.children;
    const leftCount = leftChildren?.length ?? 0;
    const rightCount = rightChildren?.length ?? 0;
    const leftHasChildren = leftItem.hasChildren === true || leftCount > 0;
    const rightHasChildren = rightItem.hasChildren === true || rightCount > 0;
    if (leftCount !== rightCount || leftHasChildren !== rightHasChildren) return false;
    if (leftCount > 0 && leftChildren !== undefined && rightChildren !== undefined) {
      const nextLeftAncestors = new Set<TreeItem>(leftAncestors);
      nextLeftAncestors.add(leftItem);
      const nextRightAncestors = new Set<TreeSnapshot["items"][number]>(rightAncestors);
      nextRightAncestors.add(rightItem);
      if (
        !sameTreeShape(
          leftChildren,
          rightChildren,
          nextLeftAncestors,
          nextRightAncestors,
          depth + 1,
          budget,
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

function boundedCount(value: number | undefined): number {
  return boundedCompositeCount(value);
}

function trailingEntries(
  entries: readonly VisibleTreeItem[],
  count: number,
): readonly VisibleTreeItem[] {
  return count <= 0 ? [] : entries.slice(-count);
}

interface TreeScanBudget {
  remaining: number;
}
