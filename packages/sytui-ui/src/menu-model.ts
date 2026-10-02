import type { SelectionController } from "@sytui/controllers";
import type { UIKey } from "@sytui/jsx";

import { collectionTarget } from "./collection-target.ts";
import { activeTabIndex, boundedComponentId, sameKey, scopedNodeId } from "./component-utils.ts";
import type { MenuItem, MenuPartStyles, MenuProps } from "./component-types.ts";
import { matchingSelectionSnapshot } from "./controllers.ts";
import { actionableItems, isRecord, menuItemKind } from "./menu-validation.ts";

export interface MenuRenderOptions {
  readonly activeActionIndex: number;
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

export interface MenuItemState {
  readonly disabled: boolean;
  readonly active: boolean;
  readonly selected: boolean;
  readonly submenuItems: readonly MenuItem[] | undefined;
  readonly hasSubmenu: boolean;
  readonly submenuOpen: boolean;
  readonly itemKey: MenuItem["id"] | undefined;
  readonly itemNodeId: MenuProps["id"];
}

export function menuItemState(
  item: MenuItem,
  index: number,
  options: MenuRenderOptions,
): MenuItemState {
  const disabled = options.disabled || item.disabled === true;
  const active = !disabled && options.actionIndexOffset === options.activeActionIndex;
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

function selectedMenuItem(item: MenuItem, options: MenuRenderOptions): boolean {
  if (options.selection !== undefined)
    return options.selection.selectedIds.includes(String(item.id));
  return options.selectedId === undefined
    ? item.selected === true
    : sameKey(item.id, options.selectedId);
}

export function menuItemOpen(item: MenuItem, openSubmenuId: MenuItem["id"] | null): boolean {
  return item.submenuOpen ?? item.expanded ?? item.open ?? sameKey(item.id, openSubmenuId ?? "");
}

export function submenuNodeId(itemNodeId: MenuProps["id"]): string {
  return boundedComponentId(`${String(itemNodeId)}:submenu`);
}

export function menuEntryNodeId(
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

export function menuActiveIndex(
  loading: boolean,
  items: readonly MenuItem[],
  selectedId: MenuProps["selectedId"],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
): number {
  return loading ? -1 : activeTabIndex(items, selectedId, selection?.activeIndex);
}

export function matchingMenuSelection(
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

export function menuOpenSubmenuId(controller: SelectionController | undefined): string | null {
  const snapshot: unknown = controller?.snapshot;
  if (!isRecord(snapshot)) return null;
  const value = snapshot.submenuOpenId;
  return typeof value === "string" || value === null ? value : null;
}

export function menuRelationships(
  ownerId: MenuProps["id"],
  items: readonly MenuItem[],
  itemKeys: readonly (MenuItem["id"] | undefined)[],
  loading: boolean,
  visibleActionRange: Readonly<{ readonly start: number; readonly end: number }>,
): readonly UIKey[] {
  if (loading) return [];
  const relationships: UIKey[] = [];
  let actionIndex = 0;
  items.forEach((item, index) => {
    const kind = menuItemKind(item);
    const actionCount =
      kind === "separator"
        ? 0
        : kind === "group"
          ? actionableItems(item.items ?? item.submenu ?? item.children ?? []).length
          : 1;
    const actionEnd = actionIndex + actionCount;
    const visible =
      kind === "separator" ||
      (actionCount > 0 &&
        actionIndex < visibleActionRange.end &&
        actionEnd > visibleActionRange.start);
    if (visible) {
      const id = menuEntryNodeId(ownerId, item, itemKeys[index], index);
      if (id !== undefined) relationships.push(id);
    }
    actionIndex = actionEnd;
  });
  return relationships;
}
