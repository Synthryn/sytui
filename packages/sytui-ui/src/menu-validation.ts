import type { MenuItem, MenuProps } from "./component-types.ts";

const MAX_MENU_SUBMENU_DELAY = 60_000;

export function menuItemKind(item: MenuItem): "item" | "separator" | "group" {
  if (item.separator === true || item.kind === "separator" || item.type === "separator") {
    return "separator";
  }
  if (item.kind === "group" || item.type === "group" || item.items !== undefined) return "group";
  return "item";
}

export function isCheckableItem(item: MenuItem): boolean {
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

export function actionableItems(items: readonly MenuItem[]): readonly MenuItem[] {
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

export function actionIndexBefore(items: readonly MenuItem[], index: number): number {
  return actionableItems(items.slice(0, index)).length;
}

export function itemLabel(item: MenuItem | undefined, fallback = "menu item"): string {
  const label = item?.label;
  return label === undefined || label.trim().length === 0 ? String(item?.id ?? fallback) : label;
}

export function menuItemsDisabled(items: readonly MenuItem[]): boolean {
  const actionable = actionableItems(items);
  return actionable.every((item) => item.disabled === true);
}

export function menuSurfaceDisabled(
  loading: boolean,
  items: readonly MenuItem[],
  style: MenuProps["style"],
): boolean {
  return loading || menuItemsDisabled(items) || style?.interaction?.disabled === true;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function boundedDelay(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(MAX_MENU_SUBMENU_DELAY, Math.max(0, Math.floor(value)));
}
