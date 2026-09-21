import type { TreePartStyles } from "../component-types.ts";
import {
  View as NativeView,
  type UIChild,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { createActionBinding } from "../actions.ts";
import {
  cells,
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
  scopedNodeId,
  scopedView,
} from "../component-utils.ts";
import { boundedCompositeActiveOffset } from "../scroll-area.ts";
import { Text } from "../controls.ts";
import type { TreeItem } from "./tree.ts";
import type { VisibleTreeItem } from "./tree-model.ts";
import {
  treeExpansionBindings,
  treeLinearNavigationBindings,
  treeNavigationBindings,
} from "./tree-interaction.ts";

const MAX_TREE_INDENT_COLUMNS = 16;

export function treeActiveScrollOffset(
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

export function treeItem(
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

export function treeSemantics(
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
