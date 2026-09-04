import {
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerInput,
  type ControllerResult,
  MAX_CONTROLLER_ITEMS,
  MAX_TEXT_LENGTH,
} from "./shared.ts";
import type {
  TreeControllerItem,
  TreeItemState,
  TreeLoadState,
  TreeSnapshot,
  TreeVisibleRows,
  TreeVisibleItem,
} from "./tree.ts";

export const MAX_TREE_DEPTH = 64;
export const MAX_TREE_READ_ROWS = 256;

export type TreeCommand =
  | Readonly<{
      readonly kind: "move";
      readonly delta: number;
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "first" | "last"; readonly commandId: string }>
  | Readonly<{ readonly kind: "parent" | "child"; readonly commandId: string }>
  | Readonly<{
      readonly kind: "toggle" | "expand" | "collapse";
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "typeahead";
      readonly text: string;
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "select";
      readonly toggle: boolean;
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "select-all" | "clear-selection"; readonly commandId: string }>
  | Readonly<{ readonly kind: "activate"; readonly commandId: string }>;

export interface TreeMutation {
  readonly items: readonly TreeControllerItem[];
  readonly activeId: string | null;
  readonly selectedIds: readonly string[];
  readonly selectionAnchorId: string | null;
  readonly changed: boolean;
  readonly activated: boolean;
}

export function treeCommand(input: ControllerInput): ControllerResult<TreeCommand> {
  if (typeof input !== "object" || input === null) {
    return failure(invalidInput("tree.dispatch", "invalid", "a tree controller input"));
  }
  if (input.kind === "command") {
    return treeCommandInput(input.commandId, input.amount, input.modifiers, input.text);
  }
  if (input.kind === "keyboard") return treeKeyboardCommand(input.key, input.modifiers);
  return treePointerCommand(input.gesture, input.delta, input.modifiers);
}

export function treeCommandInput(
  commandId: string,
  amount?: number,
  modifiers?: readonly ("alt" | "control" | "meta" | "shift")[],
  text?: string,
): ControllerResult<TreeCommand> {
  const toggle = modifiers?.includes("control") === true || modifiers?.includes("meta") === true;
  const extend = modifiers?.includes("shift") === true;
  switch (commandId) {
    case "tree.previous":
      return success({ kind: "move", delta: -1, extend, commandId });
    case "tree.next":
      return success({ kind: "move", delta: 1, extend, commandId });
    case "tree.first":
      return success({ kind: "first", commandId });
    case "tree.last":
      return success({ kind: "last", commandId });
    case "tree.parent":
      return success({ kind: "parent", commandId });
    case "tree.child":
      return success({ kind: "child", commandId });
    case "tree.toggle":
      return success({ kind: "toggle", commandId });
    case "tree.expand":
      return success({ kind: "expand", commandId });
    case "tree.collapse":
      return success({ kind: "collapse", commandId });
    case "tree.typeahead":
      return typeaheadCommand(text, commandId);
    case "tree.select":
      return success({ kind: "select", toggle, extend, commandId });
    case "tree.toggle-select":
      return success({ kind: "select", toggle: true, extend: false, commandId });
    case "tree.select-all":
      return success({ kind: "select-all", commandId });
    case "tree.clear-selection":
      return success({ kind: "clear-selection", commandId });
    case "tree.activate":
      return success({ kind: "activate", commandId });
    case "tree.scroll": {
      const scrollAmount = amount ?? 0;
      if (!isFiniteInteger(scrollAmount) || scrollAmount === 0) {
        return failure(
          invalidInput("tree.command", String(scrollAmount), "a non-zero integer amount"),
        );
      }
      return success({ kind: "move", delta: scrollAmount, extend, commandId });
    }
    default:
      return failure(invalidInput("tree.command", commandId, "a tree command"));
  }
}

function treeKeyboardCommand(
  key: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[] | undefined,
): ControllerResult<TreeCommand> {
  const shift = modifiers?.includes("shift") === true;
  const toggle = modifiers?.includes("control") === true || modifiers?.includes("meta") === true;
  switch (key) {
    case "ArrowUp":
    case "k":
      return success({ kind: "move", delta: -1, extend: shift, commandId: "tree.previous" });
    case "ArrowDown":
    case "j":
      return success({ kind: "move", delta: 1, extend: shift, commandId: "tree.next" });
    case "ArrowLeft":
      return success({ kind: "parent", commandId: "tree.parent" });
    case "ArrowRight":
      return success({ kind: "child", commandId: "tree.child" });
    case "Home":
      return success({ kind: "first", commandId: "tree.first" });
    case "End":
      return success({ kind: "last", commandId: "tree.last" });
    case "Enter":
      return success({ kind: "activate", commandId: "tree.activate" });
    case " ":
      return success({ kind: "select", toggle, extend: false, commandId: "tree.select" });
    case "a":
    case "A":
      return toggle
        ? success({ kind: "select-all", commandId: "tree.select-all" })
        : typeaheadKey(key, modifiers);
    default:
      return typeaheadKey(key, modifiers);
  }
}

function typeaheadCommand(
  text: string | undefined,
  commandId: string,
): ControllerResult<TreeCommand> {
  if (!isPrintableText(text)) {
    return failure(invalidInput("tree.typeahead", "invalid", "bounded printable typeahead text"));
  }
  return success({ kind: "typeahead", text, commandId });
}

function typeaheadKey(
  key: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[] | undefined,
): ControllerResult<TreeCommand> {
  if (modifiers?.includes("control") || modifiers?.includes("meta") || modifiers?.includes("alt")) {
    return failure(invalidInput("tree.keyboard", key, "a supported tree key"));
  }
  return typeaheadCommand(key, "tree.typeahead");
}

function isPrintableText(value: string | undefined): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 65_536) return false;
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
      continue;
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) return false;
    if (codeUnit < 0x20 || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return false;
  }
  return true;
}

function treePointerCommand(
  gesture: Extract<ControllerInput, { readonly kind: "pointer" }>["gesture"],
  delta: number | undefined,
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[] | undefined,
): ControllerResult<TreeCommand> {
  const toggle = modifiers?.includes("control") === true || modifiers?.includes("meta") === true;
  const extend = modifiers?.includes("shift") === true;
  if (gesture === "activate") {
    return success({ kind: "select", toggle, extend, commandId: "tree.select" });
  }
  if (gesture === "context") return success({ kind: "toggle", commandId: "tree.toggle" });
  if (gesture === "scroll") {
    const scrollDelta = delta ?? 0;
    if (!isFiniteInteger(scrollDelta) || scrollDelta === 0) {
      return failure(invalidInput("tree.pointer", String(scrollDelta), "a non-zero integer delta"));
    }
    return success({ kind: "move", delta: scrollDelta, extend, commandId: "tree.scroll" });
  }
  return failure(invalidInput("tree.pointer", gesture, "activate, context, or scroll"));
}

export function targetIndex(
  input: ControllerInput,
  visible: readonly TreeVisibleItem[],
): ControllerResult<number | undefined> {
  const index = input.kind === "command" || input.kind === "pointer" ? input.index : undefined;
  const id =
    input.kind === "command" || input.kind === "pointer"
      ? (input.itemId ?? input.targetId ?? input.sourceId)
      : undefined;
  if (id !== undefined) {
    if (typeof id !== "string" || id.length === 0 || id.length > 256) {
      return failure(
        invalidInput(
          "tree.target",
          typeof id !== "string" ? "invalid" : id.length === 0 ? "empty" : "oversized",
          "a bounded item ID",
        ),
      );
    }
    const semanticIndex = visible.findIndex((item) => item.id === id);
    if (semanticIndex < 0) {
      return failure(invalidInput("tree.target", id, "an existing visible tree ID"));
    }
    if (visible[semanticIndex]?.disabled) {
      return failure(invalidInput("tree.target", id, "an enabled visible tree ID"));
    }
    return success(semanticIndex);
  }
  if (index === undefined) return success(undefined);
  if (!isFiniteInteger(index) || index < 0 || index >= visible.length) {
    return failure(invalidInput("tree.target", String(index), "an existing visible tree index"));
  }
  if (visible[index]?.disabled) {
    return failure(invalidInput("tree.target", String(index), "an enabled visible tree index"));
  }
  return success(index);
}

export function createSnapshot(
  items: readonly TreeControllerItem[],
  requestedActiveId: string | undefined,
  selectedId: string | undefined,
  revision: bigint,
  selectionMode: "single" | "multiple" = "single",
  requestedSelectedIds?: readonly string[],
  selectionAnchorId?: string,
): TreeSnapshot {
  const selectedIds = normalizeSelectedIds(
    items,
    selectionMode,
    requestedSelectedIds ?? (selectedId === undefined ? selectedIdsFromItems(items) : [selectedId]),
  );
  const visibleItems = flattenTree(items, new Set(selectedIds));
  const activeIndex = activeIndexFor(visibleItems, requestedActiveId, selectedIds);
  const activeId = visibleItems[activeIndex]?.id ?? null;
  const anchor =
    selectionAnchorId !== undefined && selectedIds.includes(selectionAnchorId)
      ? selectionAnchorId
      : (selectedIds[0] ?? null);
  return Object.freeze({
    kind: "tree" as const,
    revision,
    status: "active" as const,
    items,
    visibleItems,
    visibleCount: visibleItems.length,
    activeIndex,
    activeId,
    focusedId: activeId,
    selectedId: selectedIds[0] ?? null,
    selectedIds: Object.freeze([...selectedIds]),
    selectionMode,
    selectionAnchorId: anchor ?? null,
  });
}

export function readTreeRows(
  snapshot: Pick<TreeSnapshot, "visibleItems">,
  start: number,
  limit: number,
  operation: string,
): ControllerResult<TreeVisibleRows> {
  if (!isFiniteInteger(start) || start < 0 || start > snapshot.visibleItems.length) {
    return failure(invalidInput(operation, String(start), "a bounded row start"));
  }
  if (!isFiniteInteger(limit) || limit < 0 || limit > MAX_TREE_READ_ROWS) {
    return failure(
      invalidInput(operation, String(limit), `a row limit from 0 to ${MAX_TREE_READ_ROWS}`),
    );
  }
  const end = Math.min(snapshot.visibleItems.length, start + limit);
  return success(
    Object.freeze({
      start,
      end,
      total: snapshot.visibleItems.length,
      rows: Object.freeze(snapshot.visibleItems.slice(start, end)),
      complete: end >= snapshot.visibleItems.length,
    }),
  );
}

function flattenTree(
  items: readonly TreeControllerItem[],
  selectedIds: ReadonlySet<string>,
): readonly TreeVisibleItem[] {
  const visible: TreeVisibleItem[] = [];
  const visit = (item: TreeControllerItem, depth: number, parentId: string | null): void => {
    if (visible.length >= MAX_CONTROLLER_ITEMS || depth > MAX_TREE_DEPTH) return;
    const children = item.children;
    const hasChildren =
      item.hasChildren === true || (children !== undefined && children.length > 0);
    const loadState = treeLoadState(item);
    const expanded = hasChildren && item.expanded === true;
    const error = treeItemError(item);
    visible.push(
      Object.freeze({
        id: item.id,
        label: item.label,
        depth,
        parentId,
        hasChildren,
        expanded,
        selected: item.disabled !== true && selectedIds.has(item.id),
        disabled: item.disabled === true,
        state: loadState,
        loadState,
        status: loadState,
        error,
      }),
    );
    if (!expanded || children === undefined || loadState !== "ready") return;
    for (const child of children) {
      visit(child, depth + 1, item.id);
      if (visible.length >= MAX_CONTROLLER_ITEMS) return;
    }
  };
  for (const item of items) {
    visit(item, 0, null);
    if (visible.length >= MAX_CONTROLLER_ITEMS) break;
  }
  return Object.freeze(visible);
}

function activeIndexFor(
  visible: readonly TreeVisibleItem[],
  requestedActiveId: string | undefined,
  selectedIds: readonly string[],
): number {
  const requested = requestedActiveId === undefined ? -1 : enabledIndex(visible, requestedActiveId);
  if (requested >= 0) return requested;
  for (const selectedId of selectedIds) {
    const selected = enabledIndex(visible, selectedId);
    if (selected >= 0) return selected;
  }
  return firstEnabled(visible);
}

function enabledIndex(visible: readonly TreeVisibleItem[], id: string): number {
  const index = visible.findIndex((item) => item.id === id);
  if (index < 0) return -1;
  const item = visible[index];
  return item === undefined || item.disabled ? -1 : index;
}

export function firstEnabled(visible: readonly TreeVisibleItem[]): number {
  return visible.findIndex((item) => !item.disabled);
}

export function lastEnabled(visible: readonly TreeVisibleItem[]): number {
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    const item = visible[index];
    if (item !== undefined && !item.disabled) return index;
  }
  return -1;
}

export function adjacentEnabled(
  visible: readonly TreeVisibleItem[],
  currentIndex: number,
  delta: number,
): number {
  if (visible.length === 0 || !isFiniteInteger(delta) || delta === 0) return currentIndex;
  const direction = delta > 0 ? 1 : -1;
  let remaining = Math.min(Math.abs(delta), MAX_CONTROLLER_ITEMS);
  let index = currentIndex;
  while (remaining > 0) {
    index += direction;
    if (index < 0 || index >= visible.length) return currentIndex;
    const item = visible[index];
    if (item !== undefined && !item.disabled) remaining -= 1;
  }
  return index;
}

export function firstChildIndex(
  visible: readonly TreeVisibleItem[],
  activeIndex: number,
  parentId: string,
): number {
  const activeDepth = visible[activeIndex]?.depth ?? 0;
  for (let index = activeIndex + 1; index < visible.length; index += 1) {
    const candidate = visible[index];
    if (candidate === undefined || candidate.depth <= activeDepth) break;
    if (candidate.depth === activeDepth + 1 && candidate.parentId === parentId) {
      if (!candidate.disabled) return index;
    }
  }
  return -1;
}

/** Find the next visible enabled label beginning with a bounded query. */
export function typeaheadIndex(
  visible: readonly TreeVisibleItem[],
  currentIndex: number,
  text: string,
): number {
  if (visible.length === 0 || text.length === 0 || text.length > 65_536) return -1;
  const query = text.toLowerCase();
  const start =
    currentIndex < 0 ? visible.length - 1 : currentIndex >= visible.length ? 0 : currentIndex;
  for (let offset = 1; offset <= visible.length; offset += 1) {
    const index = (start + offset) % visible.length;
    const item = visible[index];
    if (item !== undefined && !item.disabled && item.label.toLowerCase().startsWith(query)) {
      return index;
    }
  }
  return -1;
}

export function visibleIndex(visible: readonly TreeVisibleItem[], id: string): number {
  const index = visible.findIndex((item) => item.id === id);
  if (index < 0) return -1;
  const item = visible[index];
  return item === undefined || item.disabled ? -1 : index;
}

export function updateExpanded(
  items: readonly TreeControllerItem[],
  id: string,
  expanded: boolean,
): Readonly<{ readonly items: readonly TreeControllerItem[]; readonly changed: boolean }> {
  let changed = false;
  const nextItems: TreeControllerItem[] = [];
  for (const item of items) {
    let nextItem = item;
    const children = item.children;
    const hasChildren =
      item.hasChildren === true || (children !== undefined && children.length > 0);
    if (item.id === id && hasChildren && item.expanded !== expanded) {
      nextItem = Object.freeze({ ...item, expanded });
      changed = true;
    } else if (children !== undefined) {
      const childUpdate = updateExpanded(children, id, expanded);
      if (childUpdate.changed) {
        nextItem = Object.freeze({ ...item, children: childUpdate.items });
        changed = true;
      }
    }
    nextItems.push(nextItem);
  }
  return changed ? { items: Object.freeze(nextItems), changed: true } : { items, changed: false };
}

export function updateTreeItem(
  items: readonly TreeControllerItem[],
  id: string,
  update: (item: TreeControllerItem) => TreeControllerItem,
): Readonly<{ readonly items: readonly TreeControllerItem[]; readonly changed: boolean }> {
  let changed = false;
  const nextItems: TreeControllerItem[] = [];
  for (const item of items) {
    let nextItem = item;
    if (item.id === id) {
      nextItem = update(item);
      changed = nextItem !== item;
    } else if (item.children !== undefined) {
      const childUpdate = updateTreeItem(item.children, id, update);
      if (childUpdate.changed) {
        nextItem = Object.freeze({ ...item, children: childUpdate.items });
        changed = true;
      }
    }
    nextItems.push(nextItem);
    if (changed && item.id === id) {
      nextItems.push(...items.slice(nextItems.length));
      break;
    }
  }
  return changed ? { items: Object.freeze(nextItems), changed: true } : { items, changed: false };
}

export function validateTreeItems(
  items: readonly TreeControllerItem[],
): readonly TreeControllerItem[] {
  if (!Array.isArray(items)) throw new ControllerInputError("tree items must be an array");
  if (items.length > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`at most ${MAX_CONTROLLER_ITEMS} tree items are supported`);
  }
  const ids = new Set<string>();
  let count = 0;
  const normalize = (
    source: unknown,
    depth: number,
    ancestors: ReadonlySet<object>,
  ): readonly TreeControllerItem[] => {
    if (depth > MAX_TREE_DEPTH) {
      throw new ControllerInputError("tree depth exceeds the safety bound");
    }
    if (!isTreeItemArray(source)) throw new ControllerInputError("tree children must be arrays");
    const normalized: TreeControllerItem[] = [];
    for (const item of source) {
      assertValidTreeItem(item, ancestors);
      if (ids.has(item.id)) throw new ControllerInputError(`duplicate tree item ${item.id}`);
      ids.add(item.id);
      count += 1;
      if (count > MAX_CONTROLLER_ITEMS) {
        throw new ControllerInputError(`at most ${MAX_CONTROLLER_ITEMS} tree items are supported`);
      }
      const children = item.children;
      const nextAncestors = new Set<object>(ancestors);
      nextAncestors.add(item);
      const normalizedChildren =
        children === undefined || children.length === 0
          ? undefined
          : normalize(children, depth + 1, nextAncestors);
      const hasChildren = item.hasChildren === true || normalizedChildren !== undefined;
      const loadState = normalizeLoadState(item, hasChildren, normalizedChildren);
      const error = treeItemError(item);
      normalized.push(
        Object.freeze({
          id: item.id,
          label: item.label,
          ...(normalizedChildren === undefined ? {} : { children: normalizedChildren }),
          ...(hasChildren ? { hasChildren: true } : {}),
          ...(hasChildren && item.expanded === true ? { expanded: true } : {}),
          ...(item.selected === true ? { selected: true } : {}),
          ...(item.disabled === true ? { disabled: true } : {}),
          ...(loadState !== "ready" || item.loadState !== undefined || item.loading === true
            ? { loadState }
            : {}),
          ...(error === null ? {} : { error }),
        }),
      );
    }
    return Object.freeze(normalized);
  };
  return normalize(items, 0, new Set<object>());
}

function isTreeItemArray(value: unknown): value is readonly TreeControllerItem[] {
  return Array.isArray(value);
}

function assertValidTreeItem(
  item: unknown,
  ancestors: ReadonlySet<object>,
): asserts item is TreeControllerItem {
  if (!isRecord(item)) {
    throw new ControllerInputError("tree items must be objects");
  }
  if (ancestors.has(item)) throw new ControllerInputError("tree contains a cycle");
  if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > 256) {
    throw new ControllerInputError("tree item IDs must be non-empty and bounded");
  }
  if (typeof item.label !== "string" || item.label.length > MAX_TEXT_LENGTH) {
    throw new ControllerInputError("tree item labels must be bounded");
  }
  if (item.children !== undefined && !Array.isArray(item.children)) {
    throw new ControllerInputError("tree children must be arrays");
  }
  for (const field of ["expanded", "selected", "disabled"] as const) {
    if (item[field] !== undefined && typeof item[field] !== "boolean") {
      throw new ControllerInputError(`tree ${field} must be boolean`);
    }
  }
  if (!validTreeItemState(item.state)) throw new ControllerInputError("tree item state is invalid");
  if (
    item.error !== undefined &&
    (typeof item.error !== "string" || item.error.length > MAX_TEXT_LENGTH)
  ) {
    throw new ControllerInputError("tree item errors must be bounded strings");
  }
  if (item.hasChildren !== undefined && typeof item.hasChildren !== "boolean") {
    throw new ControllerInputError("tree hasChildren must be boolean");
  }
  if (item.loading !== undefined && typeof item.loading !== "boolean") {
    throw new ControllerInputError("tree loading must be boolean");
  }
  if (item.loadState !== undefined && !validLoadState(item.loadState)) {
    throw new ControllerInputError("tree loadState is invalid");
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLoadState(
  item: TreeControllerItem,
  hasChildren: boolean,
  children: readonly TreeControllerItem[] | undefined,
): TreeLoadState {
  if (item.loading === true) return "loading";
  if (item.loadState !== undefined) return item.loadState;
  if (item.state !== undefined) {
    return typeof item.state === "string" ? item.state : item.state.kind;
  }
  if (item.error !== undefined) return "error";
  if (children !== undefined && children.length > 0) return "ready";
  return hasChildren ? "unloaded" : "ready";
}

export function treeLoadState(item: TreeControllerItem): TreeLoadState {
  if (item.loading === true) return "loading";
  if (item.loadState !== undefined) return item.loadState;
  if (item.state !== undefined) {
    if (typeof item.state === "string") return item.state;
    return item.state.kind;
  }
  if (item.error !== undefined) return "error";
  return item.hasChildren === true && (item.children === undefined || item.children.length === 0)
    ? "unloaded"
    : "ready";
}

export function treeItemError(item: TreeControllerItem): string | null {
  if (item.error !== undefined) return item.error;
  if (item.loadState === "error" || item.state === "error") return "unable to load tree item";
  if (item.state !== undefined && typeof item.state !== "string" && item.state.kind === "error") {
    return item.state.message ?? "unable to load tree item";
  }
  return null;
}

function validLoadState(value: unknown): value is TreeLoadState {
  return value === "ready" || value === "unloaded" || value === "loading" || value === "error";
}

function validTreeItemState(value: unknown): value is TreeItemState | undefined {
  if (value === undefined || validLoadState(value)) return true;
  if (!isRecord(value) || !validLoadState(value.kind)) return false;
  const message = value.message;
  return (
    message === undefined || (typeof message === "string" && message.length <= MAX_TEXT_LENGTH)
  );
}

export function initialSelectedId(
  items: readonly TreeControllerItem[],
  requested: string | undefined,
): string | undefined {
  if (requested !== undefined) {
    const found = findTreeItem(items, requested);
    if (found === undefined || found.disabled === true) {
      throw new ControllerInputError("selectedId must identify an enabled tree item");
    }
    return requested;
  }
  return selectedIdsFromItems(items)[0];
}

export function selectedIdsFromItems(items: readonly TreeControllerItem[]): readonly string[] {
  const selected: string[] = [];
  const visit = (source: readonly TreeControllerItem[]): void => {
    for (const item of source) {
      if (item.selected === true && item.disabled !== true) selected.push(item.id);
      if (item.children !== undefined) visit(item.children);
    }
  };
  visit(items);
  return selected;
}

function normalizeSelectedIds(
  items: readonly TreeControllerItem[],
  mode: "single" | "multiple",
  requested: readonly string[],
): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const id of requested) {
    const item = findTreeItem(items, id);
    if (item === undefined || item.disabled === true || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (mode === "single") break;
  }
  return result;
}

function findTreeItem(
  items: readonly TreeControllerItem[],
  id: string,
): TreeControllerItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const found = item.children === undefined ? undefined : findTreeItem(item.children, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

type TreeSnapshotLike = Omit<TreeSnapshot, "kind"> & Readonly<{ readonly kind: string }>;

export function sameSnapshotContent(left: TreeSnapshotLike, right: TreeSnapshotLike): boolean {
  return (
    sameSnapshotSelection(left, right) &&
    sameVisibleContent(left.visibleItems, right.visibleItems) &&
    sameTreeContent(left.items, right.items)
  );
}

function sameSnapshotSelection(left: TreeSnapshotLike, right: TreeSnapshotLike): boolean {
  return (
    left.activeId === right.activeId &&
    left.selectedId === right.selectedId &&
    left.selectionMode === right.selectionMode &&
    left.selectionAnchorId === right.selectionAnchorId &&
    sameIds(left.selectedIds, right.selectedIds)
  );
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function sameVisibleContent(
  left: readonly TreeVisibleItem[],
  right: readonly TreeVisibleItem[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (!sameVisibleItem(left[index], right[index])) return false;
  }
  return true;
}

function sameVisibleItem(
  left: TreeVisibleItem | undefined,
  right: TreeVisibleItem | undefined,
): boolean {
  return (
    left?.id === right?.id &&
    left?.label === right?.label &&
    left?.depth === right?.depth &&
    left?.parentId === right?.parentId &&
    left?.hasChildren === right?.hasChildren &&
    left?.expanded === right?.expanded &&
    left?.selected === right?.selected &&
    left?.disabled === right?.disabled &&
    left?.state === right?.state &&
    left?.error === right?.error
  );
}

function sameTreeContent(
  left: readonly TreeControllerItem[],
  right: readonly TreeControllerItem[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftItem = left[index];
    const rightItem = right[index];
    if (!sameTreeItemContent(leftItem, rightItem)) return false;
    const leftChildren = leftItem?.children;
    const rightChildren = rightItem?.children;
    if (leftChildren === undefined || rightChildren === undefined) {
      if (leftChildren !== rightChildren) return false;
    } else if (!sameTreeContent(leftChildren, rightChildren)) {
      return false;
    }
  }
  return true;
}

function sameTreeItemContent(
  left: TreeControllerItem | undefined,
  right: TreeControllerItem | undefined,
): boolean {
  return (
    left?.id === right?.id &&
    left?.label === right?.label &&
    left?.expanded === right?.expanded &&
    left?.selected === right?.selected &&
    left?.disabled === right?.disabled &&
    left?.hasChildren === right?.hasChildren &&
    left?.loadState === right?.loadState &&
    left?.loading === right?.loading &&
    left?.error === right?.error
  );
}

export function describeTreeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
}
