import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UIChild,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { collectionTarget } from "./collection-target.ts";
import {
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withExpanded,
  withRelationships,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import {
  activeTabIndex,
  applyPartStyle,
  cleanProps,
  collectionActionId,
  collectionItemKeys,
  scopedView,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import type { MenuItem, MenuProps } from "./component-types.ts";
import { menuItemState, submenuNodeId, type MenuRenderOptions } from "./menu-model.ts";
import { menuItemBindings } from "./menu-interaction.ts";
import { menuItemChildren } from "./menu-layout.ts";
import { actionableItems, isCheckableItem, itemLabel, menuItemKind } from "./menu-validation.ts";

export function renderEntries(options: MenuRenderOptions): UIElement[] {
  return renderEntriesWithActionCount(options).entries;
}

function renderEntriesWithActionCount(options: MenuRenderOptions): {
  readonly entries: UIElement[];
  readonly actionCount: number;
} {
  const result: UIElement[] = [];
  let actionCount = 0;
  options.items.forEach((item, index) => {
    const entryOptions = {
      ...options,
      actionIndexOffset: options.actionIndexOffset + actionCount,
    };
    const entryKind = menuItemKind(item);
    if (entryKind === "separator") {
      result.push(renderSeparator(item, index, entryOptions));
      return;
    }
    if (entryKind === "group") {
      const group = renderGroup(item, index, entryOptions);
      actionCount += group.actionCount;
      if (group.element !== undefined) result.push(group.element);
      return;
    }
    if (menuItemInWindow(entryOptions, options)) {
      const element = renderItem(item, index, entryOptions);
      result.push(element.item);
      if (element.submenu !== undefined) result.push(element.submenu);
    }
    actionCount += 1;
  });
  return { entries: result, actionCount };
}

function menuItemInWindow(item: MenuRenderOptions, window: MenuRenderOptions): boolean {
  return (
    item.actionIndexOffset >= window.visibleActionStart &&
    item.actionIndexOffset < window.visibleActionEnd
  );
}

function renderItem(
  item: MenuItem,
  itemIndex: number,
  options: MenuRenderOptions,
): { readonly item: UIElement; readonly submenu?: UIElement } {
  const state = menuItemState(item, itemIndex, options);
  const { disabled, active, selected, submenuItems, hasSubmenu, submenuOpen, itemKey, itemNodeId } =
    state;
  const label = itemLabel(item);
  const children = menuItemChildren(item, label, selected, hasSubmenu, submenuOpen, options);
  const itemElement = scopedView(
    cleanProps({
      id: itemNodeId,
      label,
      className: options.partStyles?.item?.className,
      children,
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(undefined, {
            direction: item.description === undefined ? "row" : "column",
            overflow: "clip",
          }),
          options.partStyles?.item?.style,
        ),
        { disabled, focusable: active },
      ),
      semantics: withRole(
        menuItemSemantics(
          item,
          selected,
          disabled,
          hasSubmenu,
          submenuOpen,
          itemNodeId,
          options.ownerId,
        ),
        options.role === "listbox" ? "option" : "menuitem",
        label,
      ),
      bindings: menuItemBindings(item, {
        active,
        closeCommandId: options.closeCommandId,
        dismissible: options.dismissible,
        disabled,
        hasSubmenu,
        navigation: options.navigation,
        label: options.label,
        routedBindings: options.routedBindings,
        selectCommandId: options.selectCommandId,
        submenuCommandId: options.submenuCommandId,
        typeahead: options.typeahead,
        itemNodeId,
        itemActionId: collectionActionId(
          options.ownerId,
          collectionTarget(item) === undefined ? "menu-item" : "item",
          collectionTarget(item) ?? itemKey,
          options.actionIndexOffset,
        ),
        itemLabel: label,
      }),
    }),
    collectionTarget(item) === undefined ? options.ownerId : undefined,
    "menu-item",
    itemKey,
    itemIndex,
  );
  if (!hasSubmenu || !submenuOpen) return { item: itemElement };
  const submenuId = itemNodeId === undefined ? undefined : submenuNodeId(itemNodeId);
  const submenu = NativeOverlay(
    cleanProps({
      ...(submenuId === undefined ? {} : { id: submenuId }),
      layer: "popover",
      anchorId: itemNodeId,
      className: options.partStyles?.submenu?.className,
      children: renderSubmenu(item, submenuItems ?? [], options, submenuId),
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(undefined, { direction: "column", overflow: "clip" }),
          options.partStyles?.submenu?.style,
        ),
        { disabled: false, focusable: false },
      ),
      semantics: withRole(
        withRelationships({}, itemNodeId === undefined ? [] : [itemNodeId]),
        "menu",
        `${label} submenu`,
      ),
    }),
  );
  return { item: itemElement, submenu };
}

function renderSubmenu(
  parent: MenuItem,
  items: readonly MenuItem[],
  options: MenuRenderOptions,
  submenuId: string | undefined,
): UIElement {
  const submenuItems = actionableItems(items);
  const activeActionIndex = activeTabIndex(submenuItems, undefined);
  const submenuOptions: MenuRenderOptions = {
    ...options,
    activeActionIndex,
    actionIndexOffset: 0,
    closeCommandId: options.submenuCloseCommandId,
    itemKeys: collectionItemKeys(items.map((item) => item.id)),
    items,
    label: `${options.label} ${itemLabel(parent)}`,
    ownerId: submenuId,
    openSubmenuId: null,
    routedBindings: undefined,
    selection: undefined,
    visibleActionStart: 0,
    visibleActionEnd: Number.MAX_SAFE_INTEGER,
  };
  return NativeView(
    cleanProps({
      ...(submenuId === undefined ? {} : { id: `${submenuId}:content` }),
      label: submenuOptions.label,
      children:
        items.length === 0
          ? [Text({ text: "no menu items", tone: "muted" })]
          : renderEntries(submenuOptions),
      style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
        disabled: false,
        focusable: false,
      }),
      semantics: withRole({}, "menu", submenuOptions.label),
    }),
  );
}

function renderGroup(
  item: MenuItem,
  index: number,
  options: MenuRenderOptions,
): { readonly element: UIElement | undefined; readonly actionCount: number } {
  const groupItems = item.items ?? item.submenu ?? item.children ?? [];
  const label = itemLabel(item, "group");
  const groupOptions: MenuRenderOptions = {
    ...options,
    actionIndexOffset: options.actionIndexOffset,
    itemKeys: collectionItemKeys(groupItems.map((candidate) => candidate.id)),
    items: groupItems,
    label,
    openSubmenuId: options.openSubmenuId,
    selection: options.selection,
    selectedId: options.selectedId,
  };
  const rendered = renderEntriesWithActionCount(groupOptions);
  const { entries } = rendered;
  if (entries.length === 0) return { element: undefined, actionCount: rendered.actionCount };
  const content: UIChild[] = [];
  if (item.label !== undefined && item.label.trim().length > 0) {
    content.push(applyPartStyle(Text({ text: item.label }), options.partStyles?.content));
  }
  content.push(...entries);
  return {
    actionCount: rendered.actionCount,
    element: scopedView(
      cleanProps({
        label,
        children: content,
        style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
          disabled: options.disabled,
          focusable: false,
        }),
        semantics: withRole(
          withRelationships(
            {},
            entries
              .filter((entry) => entry.kind === "view")
              .map((entry) => entry.props.id)
              .filter(isUIKey),
          ),
          "region",
          label,
        ),
      }),
      options.ownerId,
      "menu-group",
      item.id,
      index,
    ),
  };
}

function isUIKey(value: unknown): value is UIKey {
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint";
}

function renderSeparator(item: MenuItem, index: number, options: MenuRenderOptions): UIElement {
  return scopedView(
    cleanProps({
      label: itemLabel(item, "separator"),
      children: applyPartStyle(Text({ text: "─", glyph: "border" }), options.partStyles?.content),
      style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
        disabled: true,
        focusable: false,
      }),
      semantics: withRole({ value: "horizontal" }, "separator", itemLabel(item, "separator")),
      bindings: [],
    }),
    options.ownerId,
    "menu-separator",
    item.id,
    index,
  );
}

function menuItemSemantics(
  item: MenuItem,
  selected: boolean,
  disabled: boolean,
  hasSubmenu: boolean,
  submenuOpen: boolean,
  itemNodeId: MenuProps["id"],
  ownerId: MenuProps["id"],
) {
  const relationships = [
    ...(ownerId === undefined ? [] : [ownerId]),
    ...(hasSubmenu && itemNodeId !== undefined ? [submenuNodeId(itemNodeId)] : []),
  ];
  const selectedSemantics = withSelection(
    withRelationships(
      item.description === undefined ? undefined : { description: item.description },
      relationships,
    ),
    selected,
    disabled,
  );
  const semantics = hasSubmenu ? withExpanded(selectedSemantics, submenuOpen) : selectedSemantics;
  return isCheckableItem(item)
    ? { ...semantics, state: { ...semantics.state, checked: item.checked === true } }
    : semantics;
}
