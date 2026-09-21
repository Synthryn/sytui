import type { UIChild, UIElement } from "@sytui/jsx";

import { applyPartStyle, applyPartStyleToChild } from "./component-utils.ts";
import { Text } from "./controls.ts";
import type { MenuItem, MenuPartStyles } from "./component-types.ts";
import { selectionLine } from "./selection.ts";
import type { MenuRenderOptions } from "./menu-model.ts";
import { isCheckableItem } from "./menu-validation.ts";

export function menuVisibleChildren(
  loading: boolean,
  emptyLabel: string,
  renderedItems: readonly UIElement[],
): readonly UIElement[] {
  if (loading) return [Text({ text: "loading...", tone: "muted" })];
  return renderedItems.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : renderedItems;
}

export function menuActionWindow(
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

export function menuItemChildren(
  item: MenuItem,
  label: string,
  selected: boolean,
  hasSubmenu: boolean,
  submenuOpen: boolean,
  options: MenuRenderOptions,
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
