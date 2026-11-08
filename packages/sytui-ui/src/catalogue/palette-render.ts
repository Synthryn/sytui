import {
  createElement,
  copyInputControllerMetadata,
  retainInputControllerMetadata,
  type UIActionBinding,
  type UIElement,
  type UIKey,
  type UIPropValue,
} from "@sytui/jsx";
import { collectSceneNodeIds } from "@sytui/jsx/_internal/semantic-projection";
import type { ListController, TextInputController } from "@sytui/controllers";

import { createActionBinding } from "../actions.ts";
import { Input } from "../controls.ts";
import { EmptyState, FailureState, LoadingState } from "../states.ts";
import { Stack } from "../layout.ts";
import { List, type ListProps } from "../list.ts";
import { Menu, type MenuItem } from "../menu.ts";
import { Popover } from "../overlays.ts";
import { boundedCompositeCount, compositeWindowRange } from "../composite-window.ts";
import { attachCollectionTarget } from "../collection-target.ts";
import { mergeUIStyle, withRelationships, withRole } from "../component-helpers.ts";
import {
  applyPartStyle,
  boundedComponentId,
  dismissBindings,
  sameKey,
} from "../component-utils.ts";
import { suffixedId } from "./shell-policy.ts";
import { filterCommandPaletteItems, normalizeQuery } from "./palette-filter.ts";
import { inspectedPaletteItems, mergeCommandPaletteItems } from "./palette-inspection.ts";
import {
  MAX_COMMAND_PALETTE_CONFLICTS,
  MAX_COMMAND_PALETTE_TEXT_LENGTH,
  encodedSegment,
  boundedText,
} from "./palette-utils.ts";
import type {
  CommandPaletteItem,
  CommandPalettePartStyles,
  CommandPaletteProps,
  CommandPaletteStatus,
} from "./palette.ts";

// Resolve exactly one immutable source snapshot per render so predicates and revisions agree.
export function renderCommandPalette(
  props: CommandPaletteProps & { readonly columns: number },
): UIElement {
  const {
    children,
    items = [],
    inspection,
    commandRegistry,
    commandContext,
    label = "command palette",
    description = "search and run commands",
    open = false,
    query = "",
    placeholder = "type a command",
    queryLabel = "command search",
    selectedId,
    controller,
    dialogController,
    invokerId,
    queryController,
    emptyLabel = "no matching commands",
    loadingLabel = "loading commands",
    errorLabel = "unable to load commands",
    status = "ready",
    maxResults,
    maxVisibleItems,
    closeCommandId = "command-palette.close",
    dismissible = true,
    partStyles,
    id,
    ...rest
  } = props;
  const sourceItems = inspectedPaletteItems(inspection ?? commandRegistry?.inspect(commandContext));
  const paletteItems = mergeCommandPaletteItems(items, sourceItems);
  const queryControllerValue = queryController?.snapshot.value;
  const boundedQuery = normalizeQuery(queryControllerValue ?? query);
  const visibleItems = filterCommandPaletteItems(paletteItems, boundedQuery, maxResults);
  const resultId = paletteResultId(status, visibleItems, id);
  const itemTargets = paletteItemTargetIds(resultId, visibleItems);
  const listItems = paletteListItems(visibleItems, itemTargets);
  if (controller !== undefined && status === "ready") {
    reconcileController(controller, listItems);
  }
  const activeId = selectedId ?? controllerActiveId(controller, visibleItems);
  const queryId = suffixedId(id, "query");
  const search = paletteQueryInput(
    paletteQueryInputElement({
      id: queryId,
      resultId,
      label: queryLabel,
      value: boundedQuery,
      placeholder,
      controller: queryController,
      sourceValue: queryControllerValue,
      partStyles,
    }),
    closeCommandId,
    label,
    dismissible,
    controller === undefined || status !== "ready"
      ? []
      : paletteNavigationBindings(
          label,
          visibleItems.find((item) => activeId !== undefined && sameKey(item.id, activeId))
            ?.commandId ??
            "command-palette.execute",
          visibleItems.length > 0,
        ),
  );
  const result = paletteResult({
    status,
    visibleItems,
    listItems,
    listController: controller,
    selectedId: activeId,
    resultId,
    queryId,
    label,
    emptyLabel,
    loadingLabel,
    errorLabel,
    closeCommandId,
    dismissible,
    maxVisibleItems,
    columns: props.columns,
    partStyles,
    itemTargets,
  });
  const content = Stack({
    direction: "column",
    children: children === undefined ? [search, result] : [search, result, children],
    style: { layout: { overflow: "clip" } },
  });
  return Popover({
    ...rest,
    id,
    label,
    description,
    open,
    controller: dialogController,
    invokerId,
    transparent: props.transparent,
    dismissible,
    closeCommandId,
    columns: props.columns,
    partStyles: popoverPartStyles(partStyles),
    role: "dialog",
    layer: "modal",
    semantics: withRole(
      withRelationships(rest.semantics, [queryId, resultId].filter(isDefined)),
      "dialog",
      label,
    ),
    style: mergeUIStyle(rest.style, { interaction: { focusable: false } }),
    children: content,
  });
}

function paletteResultId(
  status: CommandPaletteStatus,
  items: readonly CommandPaletteItem[],
  id: UIKey | undefined,
): UIKey | undefined {
  return status === "ready" && items.length > 0 ? suffixedId(id, "results") : undefined;
}

function queryControllerForRender(
  controller: TextInputController | undefined,
  sourceValue: string | undefined,
  boundedValue: string,
): TextInputController | undefined {
  return sourceValue === undefined || sourceValue === boundedValue ? controller : undefined;
}

function paletteQueryInputElement(options: {
  readonly id: UIKey | undefined;
  readonly resultId: UIKey | undefined;
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly controller: TextInputController | undefined;
  readonly sourceValue: string | undefined;
  readonly partStyles: CommandPalettePartStyles | undefined;
}): UIElement {
  const presentationController = queryControllerForRender(
    options.controller,
    options.sourceValue,
    options.value,
  );
  const element = Input({
    id: queryInputSceneId(options.id),
    label: options.label,
    value: options.value,
    placeholder: options.placeholder,
    controller: presentationController,
    partStyles: inputPartStyles(options.partStyles),
    style: mergeUIStyle(
      { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
      options.partStyles?.query?.style,
    ),
    semantics: withRole(
      withRelationships(undefined, [options.resultId].filter(isDefined)),
      "textbox",
      options.label,
    ),
  });
  return options.controller === undefined
    ? element
    : retainInputControllerMetadata(element, options.controller);
}

function queryInputSceneId(id: UIKey | undefined): UIKey | undefined {
  if (id === undefined) return undefined;
  // Match the numeric scene identity used when the authored key is resolved in relationships.
  const sceneId = collectSceneNodeIds(createElement("input", { id })).values().next().value;
  if (sceneId === undefined) throw new Error("command palette query input has no scene ID");
  return BigInt(sceneId);
}

function inputPartStyles(
  styles: CommandPalettePartStyles | undefined,
): { readonly root: CommandPalettePartStyles["query"] } | undefined {
  return styles === undefined ? undefined : { root: styles.query };
}

function popoverPartStyles(
  styles: CommandPalettePartStyles | undefined,
): { readonly root: CommandPalettePartStyles["root"] } | undefined {
  return styles === undefined ? undefined : { root: styles.root };
}

function paletteQueryInput(
  element: UIElement,
  closeCommandId: string,
  label: string,
  dismissible: boolean,
  navigation: readonly UIActionBinding[],
): UIElement {
  const bindings = element.props.bindings;
  if (!Array.isArray(bindings)) throw new Error("command palette query input is missing bindings");
  // The query input is already focused; Enter now runs the active result instead of `input.focus`.
  const kept: readonly UIActionBinding[] =
    navigation.length === 0
      ? bindings
      : bindings.map((binding: UIActionBinding) =>
          binding.commandId === "input.focus"
            ? Object.freeze({ ...binding, keyboardRoutes: Object.freeze([]) })
            : binding,
        );
  const nextBindings = kept.concat(
    dismissible ? dismissBindings(closeCommandId, `close ${label}`) : [],
    navigation,
  );
  const reconstructed = Object.freeze({
    ...element,
    props: Object.freeze({
      ...element.props,
      bindings: Object.freeze(nextBindings) as unknown as UIPropValue,
    }),
  });
  return copyInputControllerMetadata(element, reconstructed);
}

/** The query input keeps focus, so it drives the result list: arrows move, Enter runs the active command. */
function paletteNavigationBindings(
  label: string,
  activeCommandId: string,
  hasResults: boolean,
): readonly UIActionBinding[] {
  if (!hasResults) return [];
  return [
    keyBinding("selection.next", `next ${label} result`, "ArrowDown"),
    keyBinding("selection.previous", `previous ${label} result`, "ArrowUp"),
    keyBinding(activeCommandId, `run ${label} result`, "Enter"),
  ];
}

function keyBinding(commandId: string, title: string, key: string): UIActionBinding {
  return createActionBinding({
    commandId,
    title,
    keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze([key]) })]),
    pointerRoutes: Object.freeze([]),
  });
}

function paletteListItems(
  items: readonly CommandPaletteItem[],
  targetIds: readonly (UIKey | undefined)[],
): ListProps["items"] {
  return items.map((item, index) =>
    attachCollectionTarget(
      {
        id: item.id,
        label: item.label,
        description: itemDescription(item),
        disabled: item.disabled,
        selected: item.selected,
        commandId: item.commandId ?? "command-palette.execute",
      },
      targetIds[index],
    ),
  );
}

function paletteResult(options: {
  readonly status: CommandPaletteStatus;
  readonly visibleItems: readonly CommandPaletteItem[];
  readonly listItems: ListProps["items"];
  readonly listController: ListController | undefined;
  readonly selectedId: UIKey | undefined;
  readonly resultId: UIKey | undefined;
  readonly queryId: UIKey | undefined;
  readonly label: string;
  readonly emptyLabel: string;
  readonly loadingLabel: string;
  readonly errorLabel: string;
  readonly closeCommandId: string;
  readonly columns: number;
  readonly dismissible: boolean;
  readonly maxVisibleItems: number | undefined;
  readonly partStyles: CommandPalettePartStyles | undefined;
  readonly itemTargets: readonly (UIKey | undefined)[];
}): UIElement {
  const statusLabel = `${options.label} status`;
  switch (options.status) {
    case "loading":
      return LoadingState({ label: statusLabel, message: options.loadingLabel });
    case "error":
      return FailureState({ label: statusLabel, message: options.errorLabel });
    case "ready":
      if (options.visibleItems.length === 0) {
        return EmptyState({
          label: statusLabel,
          message: options.emptyLabel,
          partStyles:
            options.partStyles?.empty === undefined
              ? undefined
              : { root: options.partStyles.empty },
        });
      }
      if (needsRichResults(options.visibleItems)) return richPaletteResults(options);
      return List({
        id: options.resultId,
        label: `${options.label} results`,
        items: options.listItems,
        selectedId: options.selectedId,
        controller: options.listController,
        maxVisibleItems: options.maxVisibleItems,
        scrollCommandId: "selection.scroll",
        emptyLabel: options.emptyLabel,
        partStyles:
          options.partStyles === undefined
            ? undefined
            : {
                root: options.partStyles.list,
                item: options.partStyles.item,
              },
        style: mergeUIStyle(
          { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
          options.partStyles?.list?.style,
        ),
        semantics: withRole(
          withRelationships(undefined, [options.queryId].filter(isDefined)),
          "list",
          `${options.label} results`,
        ),
      });
  }
}

function needsRichResults(items: readonly CommandPaletteItem[]): boolean {
  return items.some((item) => item.group !== undefined || item.shortcut !== undefined);
}

function richPaletteResults(options: {
  readonly visibleItems: readonly CommandPaletteItem[];
  readonly listItems: ListProps["items"];
  readonly listController: ListController | undefined;
  readonly selectedId: UIKey | undefined;
  readonly resultId: UIKey | undefined;
  readonly queryId: UIKey | undefined;
  readonly label: string;
  readonly closeCommandId: string;
  readonly columns: number;
  readonly dismissible: boolean;
  readonly maxVisibleItems: number | undefined;
  readonly partStyles: CommandPalettePartStyles | undefined;
  readonly itemTargets: readonly (UIKey | undefined)[];
}): UIElement {
  const activeIndex = richActiveIndex(options);
  const range = compositeWindowRange(
    options.visibleItems.length,
    activeIndex,
    boundedCompositeCount(options.maxVisibleItems),
  );
  const renderedItems = options.visibleItems.slice(range.start, range.end);
  const menu = Menu({
    id: options.resultId,
    label: `${options.label} results`,
    items: paletteMenuItems(renderedItems, options.itemTargets.slice(range.start, range.end)),
    selectedId: options.selectedId,
    closeCommandId: options.closeCommandId,
    columns: options.columns,
    dismissible: options.dismissible,
    role: "listbox",
    partStyles:
      options.partStyles === undefined
        ? undefined
        : {
            root: options.partStyles.list,
            item: options.partStyles.item,
            shortcut: options.partStyles.shortcut,
          },
    style: mergeUIStyle(
      { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
      options.partStyles?.list?.style,
    ),
    semantics: withRole(
      withRelationships(undefined, [options.queryId].filter(isDefined)),
      "list",
      `${options.label} results`,
    ),
  });
  return applyGroupHeadingStyle(menu, options.partStyles?.group);
}

function richActiveIndex(options: {
  readonly visibleItems: readonly CommandPaletteItem[];
  readonly listController: ListController | undefined;
  readonly selectedId: UIKey | undefined;
}): number {
  const selectedId = options.selectedId;
  if (selectedId !== undefined) {
    return options.visibleItems.findIndex((item) => sameKey(item.id, selectedId));
  }
  return options.listController?.snapshot.activeIndex ?? -1;
}

function paletteMenuItems(
  items: readonly CommandPaletteItem[],
  targetIds: readonly (UIKey | undefined)[],
): readonly MenuItem[] {
  const result: MenuItem[] = [];
  let groupLabel: string | undefined;
  let groupItems: MenuItem[] | undefined;
  for (const [index, item] of items.entries()) {
    const menuItem = attachCollectionTarget(
      {
        id: item.id,
        label: item.label,
        description: itemDescription(item),
        disabled: item.disabled,
        selected: item.selected,
        commandId: item.commandId ?? "command-palette.execute",
        ...(item.shortcut === undefined
          ? {}
          : { shortcut: boundedText(item.shortcut, MAX_COMMAND_PALETTE_TEXT_LENGTH, "") }),
      },
      targetIds[index],
    );
    const group = boundedGroup(item.group);
    if (group === undefined) {
      groupLabel = undefined;
      groupItems = undefined;
      result.push(menuItem);
      continue;
    }
    if (group !== groupLabel || groupItems === undefined) {
      groupItems = [];
      result.push({ id: `group:${group}`, label: group, kind: "group", items: groupItems });
      groupLabel = group;
    }
    groupItems.push(menuItem);
  }
  return result;
}

function paletteItemTargetIds(
  ownerId: UIKey | undefined,
  items: readonly CommandPaletteItem[],
): readonly (UIKey | undefined)[] {
  if (ownerId === undefined) return Object.freeze(items.map(() => undefined));
  const seen = new Set<string>();
  return Object.freeze(
    items.map((item, index) => {
      const itemKey = String(item.id);
      const duplicate = seen.has(itemKey);
      seen.add(itemKey);
      return boundedComponentId(
        `command-palette:item:${encodedSegment(ownerId)}:${duplicate ? `index:${index}` : `key:${encodedSegment(item.id)}`}`,
      );
    }),
  );
}

function boundedGroup(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, MAX_COMMAND_PALETTE_TEXT_LENGTH, "").trim();
  return normalized.length === 0 ? undefined : normalized;
}

function applyGroupHeadingStyle(
  menu: UIElement,
  part: CommandPalettePartStyles["group"],
): UIElement {
  if (part === undefined) return menu;
  let changed = false;
  const children = menu.children.map((child) => {
    if (!isGroupElement(child) || child.children.length === 0) return child;
    const heading = child.children[0];
    if (heading === undefined) return child;
    changed = true;
    return createElement(
      child.kind,
      child.props,
      [applyPartStyle(heading, part), ...child.children.slice(1)],
      child.key,
    );
  });
  return changed ? createElement(menu.kind, menu.props, children, menu.key) : menu;
}

function isGroupElement(element: UIElement): boolean {
  const semantics = element.props.semantics;
  return isPropRecord(semantics) && semantics.role === "region";
}

function isPropRecord(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return (
    value !== undefined && typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

function itemDescription(item: CommandPaletteItem): string | undefined {
  const description = item.description?.trim() ?? "";
  const conflicts = item.conflicts
    ?.slice(0, MAX_COMMAND_PALETTE_CONFLICTS)
    .map((value) => boundedText(value, MAX_COMMAND_PALETTE_TEXT_LENGTH, "conflict"))
    .filter((value) => value.length > 0)
    .join("; ");
  if (description.length === 0) return conflicts === "" ? undefined : conflicts;
  return conflicts === undefined || conflicts.length === 0
    ? item.description
    : `${item.description}; ${conflicts}`;
}

function controllerActiveId(
  controller: ListController | undefined,
  items: readonly CommandPaletteItem[],
): UIKey | undefined {
  const activeIndex = controller?.snapshot.activeIndex;
  if (activeIndex === undefined || activeIndex < 0 || controller === undefined) return undefined;
  const activeControllerItem = controller.snapshot.items[activeIndex];
  if (activeControllerItem === undefined) return undefined;
  return items.find((item) => sameKey(item.id, activeControllerItem.id))?.id;
}

function reconcileController(controller: ListController, items: ListProps["items"]): void {
  const snapshot = controller.snapshot;
  if (controllerItemsMatch(snapshot.items, items)) return;

  const activeId = snapshot.activeIndex < 0 ? undefined : snapshot.items[snapshot.activeIndex]?.id;
  const controllerItems = items.map((item) => ({
    id: String(item.id),
    label: item.label,
    ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
  }));
  const updated = controller.setItems(controllerItems);
  if (!updated.ok) return;

  const activeIndex = controllerItems.findIndex(
    (item) => item.id === activeId && item.disabled !== true,
  );
  const nextIndex =
    activeIndex >= 0 ? activeIndex : controllerItems.findIndex((item) => item.disabled !== true);
  if (nextIndex >= 0 && updated.value.activeIndex !== nextIndex) {
    controller.dispatch({ kind: "command", commandId: "selection.select", index: nextIndex });
  }
}

function controllerItemsMatch(
  current: readonly { readonly id: string; readonly label: string; readonly disabled?: boolean }[],
  items: ListProps["items"],
): boolean {
  if (current.length !== items.length) return false;
  for (let index = 0; index < items.length; index += 1) {
    const currentItem = current[index];
    const item = items[index];
    if (
      currentItem === undefined ||
      item === undefined ||
      currentItem.id !== String(item.id) ||
      currentItem.label !== item.label ||
      currentItem.disabled !== item.disabled
    ) {
      return false;
    }
  }
  return true;
}

function isDefined<Value>(value: Value | undefined): value is Value {
  return value !== undefined;
}
