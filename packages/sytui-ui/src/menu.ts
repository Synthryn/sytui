import type { SelectionController } from "@sytui/controllers";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UIChild,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { collectionTarget } from "./collection-target.ts";
import {
  disableBindings,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withExpanded,
  withRelationships,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeTabIndex,
  applyPartStyle,
  applyPartStyleToChild,
  boundedComponentId,
  cleanProps,
  collectionActionId,
  collectionItemKeys,
  dismissBindings,
  sameKey,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionLine } from "./selection.ts";
import type { CatalogueComponent, MenuItem, MenuPartStyles, MenuProps } from "./component-types.ts";
import { matchingSelectionSnapshot } from "./controllers.ts";
import { DEFAULT_COLUMNS } from "./catalogue/shell-policy.ts";
import {
  menuSurfaceClassName,
  menuSurfaceSemantics,
  menuSurfaceStyle,
} from "./menu-presentation.ts";
import { withResponsiveColumns } from "./responsive.ts";

const MENU_TYPEAHEAD_KEYS = Object.freeze(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    .split("")
    .filter((key) => key.toLowerCase() !== "j" && key.toLowerCase() !== "k")
    .map((key) => ({ keys: [key] })),
);
const MAX_MENU_SUBMENU_DELAY = 60_000;
/** A keyboard- and pointer-navigable menu surface. */
export const Menu: CatalogueComponent<MenuProps> = (props: MenuProps): UIElement =>
  props.columns === undefined
    ? withResponsiveColumns(props, (resolvedProps) => Menu(resolvedProps))
    : renderMenu({ ...props, columns: props.columns ?? DEFAULT_COLUMNS });

function renderMenu(props: MenuProps & { readonly columns: number }): UIElement {
  const {
    children,
    items,
    selectedId,
    emptyLabel = "no menu items",
    loading = false,
    label = "menu",
    columns,
    navigation = true,
    maxVisibleItems,
    controller,
    selectCommandId = "menu.select",
    closeCommandId = "menu.close",
    dismissible: sourceDismissible,
    submenuCommandId = "menu.submenu.open",
    submenuCloseCommandId = "menu.submenu.close",
    typeahead = false,
    submenuDelay,
    submenuCloseDelay,
    role = "menu",
    className: sourceClassName,
    bindings,
    partStyles,
    ...rest
  } = props;
  const dismissible = menuDismissible(sourceDismissible);
  const selection = matchingMenuSelection(controller, actionableItems(items));
  const openSubmenuId = menuOpenSubmenuId(controller);
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const surfaceDisabled = menuSurfaceDisabled(loading, items, rootStyle);
  const actionItems = actionableItems(items);
  const activeActionIndex = menuActiveIndex(loading, actionItems, selectedId, selection);
  const visibleActionRange = menuActionWindow(
    actionItems,
    activeActionIndex,
    maxVisibleItems,
    loading,
  );
  const activeItemId = actionItems[activeActionIndex]?.id;
  const activeIndex = actionIndexToItemIndex(items, activeActionIndex);
  const itemKeys = collectionItemKeys(items.map((item) => item.id));
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const renderedItems = renderEntries({
    activeIndex,
    activeItemId,
    actionIndexOffset: 0,
    closeCommandId,
    dismissible,
    controller,
    disabled: surfaceDisabled,
    itemKeys,
    items,
    label,
    navigation,
    openSubmenuId,
    openDelay: boundedDelay(submenuDelay),
    closeDelay: boundedDelay(submenuCloseDelay),
    ownerId: rest.id,
    partStyles,
    role,
    routedBindings,
    selectCommandId,
    selectedId,
    selection,
    submenuCloseCommandId,
    submenuCommandId,
    typeahead,
    visibleActionStart: visibleActionRange.start,
    visibleActionEnd: visibleActionRange.end,
  });
  const visibleChildren = menuVisibleChildren(loading, emptyLabel, renderedItems);
  const relationships = menuRelationships(rest.id, items, itemKeys, loading, visibleActionRange);
  const activeLabel = menuActiveLabel(items, activeItemId);
  const surfaceClassName = menuSurfaceClassName(rootStyle, sourceClassName, partStyles);
  const surfaceStyle = menuSurfaceStyle(rootStyle, partStyles, columns, surfaceDisabled);
  const surfaceSemantics = menuSurfaceSemantics(
    rest.semantics,
    loading,
    activeLabel,
    emptyLabel,
    surfaceDisabled,
    relationships,
    role,
    label,
  );
  return NativeView(
    cleanProps({
      ...rest,
      label,
      children: [...visibleChildren, ...(children === undefined ? [] : [children])],
      className: surfaceClassName,
      style: surfaceStyle,
      semantics: surfaceSemantics,
    }),
  );
}

export type { MenuItem, MenuPartStyles, MenuProps };

interface RenderEntriesOptions {
  readonly activeIndex: number;
  readonly activeItemId: MenuItem["id"] | undefined;
  readonly actionIndexOffset: number;
  readonly closeCommandId: string;
  readonly dismissible: boolean;
  readonly controller: SelectionController | undefined;
  readonly disabled: boolean;
  readonly itemKeys: readonly (MenuItem["id"] | undefined)[];
  readonly items: readonly MenuItem[];
  readonly label: string;
  readonly navigation: boolean;
  readonly openSubmenuId: MenuItem["id"] | null;
  readonly openDelay: number;
  readonly closeDelay: number;
  readonly ownerId: MenuProps["id"];
  readonly partStyles: MenuPartStyles | undefined;
  readonly role: NonNullable<MenuProps["role"]>;
  readonly routedBindings: MenuProps["bindings"];
  readonly selectCommandId: string;
  readonly selectedId: MenuProps["selectedId"];
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
  readonly submenuCloseCommandId: string;
  readonly submenuCommandId: string;
  readonly typeahead: boolean;
  readonly visibleActionStart: number;
  readonly visibleActionEnd: number;
}

function renderEntries(options: RenderEntriesOptions): UIElement[] {
  const result: UIElement[] = [];
  options.items.forEach((item, index) => {
    const entryOptions = {
      ...options,
      actionIndexOffset: options.actionIndexOffset + actionIndexBefore(options.items, index),
    };
    const entryKind = menuItemKind(item);
    if (entryKind === "separator") {
      result.push(renderSeparator(item, index, entryOptions));
      return;
    }
    if (entryKind === "group") {
      const group = renderGroup(item, index, entryOptions);
      if (group !== undefined) result.push(group);
      return;
    }
    if (!menuItemInWindow(entryOptions, options)) return;
    const element = renderItem(item, index, entryOptions);
    result.push(element.item);
    if (element.submenu !== undefined) result.push(element.submenu);
  });
  return result;
}

function menuItemInWindow(item: RenderEntriesOptions, window: RenderEntriesOptions): boolean {
  return (
    item.actionIndexOffset >= window.visibleActionStart &&
    item.actionIndexOffset < window.visibleActionEnd
  );
}

function renderItem(
  item: MenuItem,
  itemIndex: number,
  options: RenderEntriesOptions,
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

interface MenuItemState {
  readonly disabled: boolean;
  readonly active: boolean;
  readonly selected: boolean;
  readonly submenuItems: readonly MenuItem[] | undefined;
  readonly hasSubmenu: boolean;
  readonly submenuOpen: boolean;
  readonly itemKey: MenuItem["id"] | undefined;
  readonly itemNodeId: MenuProps["id"];
}

function menuItemState(
  item: MenuItem,
  index: number,
  options: RenderEntriesOptions,
): MenuItemState {
  const disabled = options.disabled || item.disabled === true;
  const active =
    !disabled &&
    (options.activeItemId === undefined
      ? index === options.activeIndex
      : sameKey(item.id, options.activeItemId));
  const selected = !disabled && selectedMenuItem(item, options);
  const submenuItems = item.submenu ?? item.children;
  const hasSubmenu = submenuItems !== undefined && submenuItems.length > 0;
  const submenuOpen = hasSubmenu && menuItemOpen(item, options.openSubmenuId) && !disabled;
  return {
    disabled,
    active,
    selected,
    submenuItems,
    hasSubmenu,
    submenuOpen,
    itemKey: options.itemKeys[index],
    itemNodeId:
      collectionTarget(item) ??
      scopedNodeId(options.ownerId, "menu-item", options.itemKeys[index], index),
  };
}

function selectedMenuItem(item: MenuItem, options: RenderEntriesOptions): boolean {
  if (options.selection !== undefined)
    return options.selection.selectedIds.includes(String(item.id));
  return options.selectedId === undefined
    ? item.selected === true
    : sameKey(item.id, options.selectedId);
}

function menuItemOpen(item: MenuItem, openSubmenuId: MenuItem["id"] | null): boolean {
  return item.submenuOpen ?? item.expanded ?? item.open ?? sameKey(item.id, openSubmenuId ?? "");
}

function menuItemChildren(
  item: MenuItem,
  label: string,
  selected: boolean,
  hasSubmenu: boolean,
  submenuOpen: boolean,
  options: RenderEntriesOptions,
): UIChild[] {
  return [
    applyPartStyle(
      Text({ text: menuIndicator(item, selected, hasSubmenu, submenuOpen) }),
      options.partStyles?.indicator,
    ),
    ...itemContent(item, label, selected, options.partStyles),
    ...(item.shortcut === undefined
      ? []
      : [applyPartStyle(Text({ text: item.shortcut }), options.partStyles?.shortcut)]),
  ];
}

function renderSubmenu(
  parent: MenuItem,
  items: readonly MenuItem[],
  options: RenderEntriesOptions,
  submenuId: string | undefined,
): UIElement {
  const submenuItems = actionableItems(items);
  const activeActionIndex = activeTabIndex(submenuItems, undefined);
  const activeItemId = submenuItems[activeActionIndex]?.id;
  const submenuOptions: RenderEntriesOptions = {
    ...options,
    activeIndex: actionIndexToItemIndex(items, activeActionIndex),
    activeItemId,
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
  options: RenderEntriesOptions,
): UIElement | undefined {
  const groupItems = item.items ?? item.submenu ?? item.children ?? [];
  const label = itemLabel(item, "group");
  const groupOptions: RenderEntriesOptions = {
    ...options,
    activeIndex: -1,
    activeItemId: options.activeItemId,
    actionIndexOffset: options.actionIndexOffset,
    itemKeys: collectionItemKeys(groupItems.map((candidate) => candidate.id)),
    items: groupItems,
    label,
    openSubmenuId: options.openSubmenuId,
    selection: options.selection,
    selectedId: options.selectedId,
  };
  const entries = renderEntries(groupOptions);
  if (entries.length === 0) return undefined;
  const content: UIChild[] = [];
  if (item.label !== undefined && item.label.trim().length > 0) {
    content.push(applyPartStyle(Text({ text: item.label }), options.partStyles?.content));
  }
  content.push(...entries);
  return scopedView(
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
  );
}

function isUIKey(value: unknown): value is UIKey {
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint";
}

function renderSeparator(item: MenuItem, index: number, options: RenderEntriesOptions): UIElement {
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

interface MenuItemBindingOptions {
  readonly active: boolean;
  readonly closeCommandId: string;
  readonly dismissible: boolean;
  readonly disabled: boolean;
  readonly hasSubmenu: boolean;
  readonly navigation: boolean;
  readonly label: string;
  readonly routedBindings: MenuProps["bindings"];
  readonly selectCommandId: string;
  readonly submenuCommandId: string;
  readonly typeahead: boolean;
  readonly itemNodeId: MenuProps["id"];
  readonly itemActionId: MenuProps["id"];
  readonly itemLabel: string;
}

function menuItemBindings(item: MenuItem, options: MenuItemBindingOptions) {
  const actionCommand =
    item.commandId ??
    (options.hasSubmenu
      ? (item.submenuCommandId ?? options.submenuCommandId)
      : options.selectCommandId);
  const bindings = [
    ...(options.active && options.routedBindings !== undefined ? options.routedBindings : []),
    ...actionBindings(
      actionCommand,
      `${options.hasSubmenu ? "open" : "select"} ${options.itemLabel}`,
      options.disabled,
      options.hasSubmenu ? ["Enter", " ", "ArrowRight"] : ["Enter", " "],
      options.itemActionId,
    ),
    ...(options.navigation && options.active
      ? selectionNavigationBindings(options.label, options.disabled)
      : []),
    ...(options.active && options.typeahead ? [typeaheadBinding(options.disabled)] : []),
    ...(options.active && options.dismissible
      ? dismissBindings(options.closeCommandId, `close ${options.label}`)
      : []),
  ];
  if (options.hasSubmenu && options.active) {
    bindings.push(
      createActionBinding({
        commandId: item.submenuCloseCommandId ?? options.closeCommandId,
        title: `close ${options.label} submenu`,
        disabled: options.disabled,
        keyboardRoutes: [{ keys: ["ArrowLeft"] }],
        pointerRoutes: [],
      }),
    );
  }
  return bindings;
}

function menuDismissible(value: boolean | undefined): boolean {
  return value !== false;
}

function typeaheadBinding(disabled: boolean) {
  return createActionBinding({
    commandId: "menu.typeahead",
    title: "find menu item",
    disabled,
    keyboardRoutes: MENU_TYPEAHEAD_KEYS,
    pointerRoutes: [],
  });
}

function itemContent(
  item: MenuItem,
  label: string,
  selected: boolean,
  partStyles: MenuPartStyles | undefined,
): readonly UIChild[] {
  const content =
    item.content === undefined
      ? selected &&
        !isCheckableItem(item) &&
        item.submenu === undefined &&
        item.children === undefined
        ? selectionLine(label)
        : Text({ text: label })
      : applyPartStyleToChild(item.content, partStyles?.content);
  const styledContent =
    item.content === undefined ? applyPartStyleToChild(content, partStyles?.content) : content;
  const contentChildren: UIChild[] = styledContent === undefined ? [] : [styledContent];
  return [
    ...contentChildren,
    ...(item.description === undefined
      ? []
      : [applyPartStyle(Text({ text: item.description, tone: "muted" }), partStyles?.content)]),
  ];
}

function menuIndicator(
  item: MenuItem,
  selected: boolean,
  hasSubmenu: boolean,
  open: boolean,
): string {
  if (item.radio === true || item.kind === "radio" || item.type === "radio") {
    return item.checked === true ? "(*)" : "( )";
  }
  if (
    item.checkbox === true ||
    item.checked !== undefined ||
    item.kind === "checkbox" ||
    item.type === "checkbox"
  ) {
    return item.checked === true ? "[x]" : "[ ]";
  }
  if (hasSubmenu) return open ? "v" : ">";
  return selected ? ">" : " ";
}

function submenuNodeId(itemNodeId: MenuProps["id"]): string {
  return boundedComponentId(`${String(itemNodeId)}:submenu`);
}

function menuItemKind(item: MenuItem): "item" | "separator" | "group" {
  if (item.separator === true || item.kind === "separator" || item.type === "separator") {
    return "separator";
  }
  if (item.kind === "group" || item.type === "group" || item.items !== undefined) return "group";
  return "item";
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
  const checkable = isCheckableItem(item);
  return checkable
    ? { ...semantics, state: { ...semantics.state, checked: item.checked === true } }
    : semantics;
}

function isCheckableItem(item: MenuItem): boolean {
  return (
    item.checked !== undefined ||
    item.checkbox === true ||
    item.radio === true ||
    item.kind === "checkbox" ||
    item.kind === "radio" ||
    item.type === "checkbox" ||
    item.type === "radio"
  );
}

function actionableItems(items: readonly MenuItem[]): readonly MenuItem[] {
  const result: MenuItem[] = [];
  for (const item of items) {
    const kind = menuItemKind(item);
    if (kind === "separator") continue;
    if (kind === "group") {
      result.push(...actionableItems(item.items ?? item.submenu ?? item.children ?? []));
    } else {
      result.push(item);
    }
  }
  return result;
}

function actionIndexToItemIndex(items: readonly MenuItem[], actionIndex: number): number {
  if (actionIndex < 0) return -1;
  let action = 0;
  for (let index = 0; index < items.length; index += 1) {
    if (menuItemKind(items[index]) !== "item") continue;
    if (action === actionIndex) return index;
    action += 1;
  }
  return -1;
}

function actionIndexBefore(items: readonly MenuItem[], index: number): number {
  return actionableItems(items.slice(0, index)).length;
}

function itemLabel(item: MenuItem | undefined, fallback = "menu item"): string {
  const label = item?.label;
  return label === undefined || label.trim().length === 0 ? String(item?.id ?? fallback) : label;
}

function menuActiveLabel(
  items: readonly MenuItem[],
  id: MenuItem["id"] | undefined,
): string | undefined {
  return id === undefined ? undefined : itemLabel(findItem(items, id));
}

function findItem(items: readonly MenuItem[], id: MenuItem["id"]): MenuItem | undefined {
  for (const item of items) {
    if (sameKey(item.id, id)) return item;
    const nested = item.items ?? item.submenu ?? item.children;
    if (nested !== undefined) {
      const found = findItem(nested, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function menuEntryNodeId(
  ownerId: MenuProps["id"],
  item: MenuItem,
  itemKey: MenuItem["id"] | undefined,
  index: number,
): MenuProps["id"] | undefined {
  const targetId = collectionTarget(item);
  if (targetId !== undefined) return targetId;
  const collection =
    menuItemKind(item) === "group"
      ? "menu-group"
      : menuItemKind(item) === "separator"
        ? "menu-separator"
        : "menu-item";
  return scopedNodeId(ownerId, collection, itemKey, index);
}

function menuItemsDisabled(items: readonly MenuItem[]): boolean {
  const actionable = actionableItems(items);
  return actionable.every((item) => item.disabled === true);
}

function menuSurfaceDisabled(
  loading: boolean,
  items: readonly MenuItem[],
  style: MenuProps["style"],
): boolean {
  return loading || menuItemsDisabled(items) || style?.interaction?.disabled === true;
}

function menuActiveIndex(
  loading: boolean,
  items: readonly MenuItem[],
  selectedId: MenuProps["selectedId"],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
): number {
  return loading ? -1 : activeTabIndex(items, selectedId, selection?.activeIndex);
}

function menuVisibleChildren(
  loading: boolean,
  emptyLabel: string,
  renderedItems: readonly UIElement[],
): readonly UIElement[] {
  if (loading) return [Text({ text: "loading...", tone: "muted" })];
  return renderedItems.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : renderedItems;
}

function menuRelationships(
  ownerId: MenuProps["id"],
  items: readonly MenuItem[],
  itemKeys: readonly (MenuItem["id"] | undefined)[],
  loading: boolean,
  visibleActionRange: Readonly<{ readonly start: number; readonly end: number }>,
): readonly UIKey[] {
  if (loading) return [];
  return items
    .map((item, index) => {
      const actionStart = actionIndexBefore(items, index);
      const actionEnd = actionStart + actionableItems([item]).length;
      const kind = menuItemKind(item);
      const visible =
        kind === "separator" ||
        (actionableItems([item]).length > 0 &&
          actionStart < visibleActionRange.end &&
          actionEnd > visibleActionRange.start);
      return visible ? menuEntryNodeId(ownerId, item, itemKeys[index], index) : undefined;
    })
    .filter((id): id is NonNullable<typeof id> => id !== undefined);
}

function menuActionWindow(
  items: readonly MenuItem[],
  active: number,
  requested: number | undefined,
  loading: boolean,
): Readonly<{ readonly start: number; readonly end: number }> {
  const total = loading ? 0 : items.length;
  if (requested === undefined || requested >= total) return { start: 0, end: total };
  const maximum = !Number.isSafeInteger(requested) || requested <= 0 ? 1 : requested;
  if (maximum >= total) return { start: 0, end: total };
  const anchor = active < 0 || active >= total ? 0 : active;
  const start = Math.min(Math.max(0, anchor - Math.floor(maximum / 2)), total - maximum);
  return { start, end: start + maximum };
}

function matchingMenuSelection(
  controller: SelectionController | undefined,
  items: readonly MenuItem[],
): ReturnType<typeof matchingSelectionSnapshot> {
  return controller === undefined
    ? undefined
    : matchingSelectionSnapshot(
        controller.snapshot,
        items.map((item) => String(item.id)),
      );
}

function menuOpenSubmenuId(controller: SelectionController | undefined): string | null {
  const snapshot: unknown = controller?.snapshot;
  if (!isRecord(snapshot)) return null;
  const value = snapshot.submenuOpenId;
  return typeof value === "string" || value === null ? value : null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedDelay(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(MAX_MENU_SUBMENU_DELAY, Math.max(0, Math.floor(value)));
}
