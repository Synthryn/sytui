import { View as NativeView, type UIElement } from "@sytui/jsx";

import { disableBindings, mergeUIStyle } from "./component-helpers.ts";
import { cleanProps, collectionItemKeys } from "./component-utils.ts";
import type { CatalogueComponent, MenuItem, MenuPartStyles, MenuProps } from "./component-types.ts";
import { DEFAULT_COLUMNS } from "./catalogue/shell-policy.ts";
import {
  menuSurfaceClassName,
  menuSurfaceSemantics,
  menuSurfaceStyle,
} from "./menu-presentation.ts";
import { menuDismissible } from "./menu-interaction.ts";
import { menuActionWindow, menuVisibleChildren } from "./menu-layout.ts";
import {
  matchingMenuSelection,
  menuActiveIndex,
  menuOpenSubmenuId,
  menuRelationships,
} from "./menu-model.ts";
import { renderEntries } from "./menu-rendering.ts";
import {
  actionableItems,
  boundedDelay,
  itemLabel,
  menuSurfaceDisabled,
} from "./menu-validation.ts";
import { withResponsiveColumns } from "./responsive.ts";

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
  const itemKeys = collectionItemKeys(items.map((item) => item.id));
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const renderedItems = renderEntries({
    activeActionIndex,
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
  const activeLabel = activeActionIndex < 0 ? undefined : itemLabel(actionItems[activeActionIndex]);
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
