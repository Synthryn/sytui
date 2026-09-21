import { createActionBinding } from "./actions.ts";
import { actionBindings, dismissBindings, selectionNavigationBindings } from "./component-utils.ts";
import type { MenuItem, MenuProps } from "./component-types.ts";

const MENU_TYPEAHEAD_KEYS = Object.freeze(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    .split("")
    .filter((key) => key.toLowerCase() !== "j" && key.toLowerCase() !== "k")
    .map((key) => ({ keys: [key] })),
);

export interface MenuItemBindingOptions {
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

export function menuItemBindings(item: MenuItem, options: MenuItemBindingOptions) {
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

export function menuDismissible(value: boolean | undefined): boolean {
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
