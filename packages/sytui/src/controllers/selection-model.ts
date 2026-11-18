import {
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerInput,
  type ControllerItem,
  type ControllerResult,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";
import type {
  SelectionControllerOptions,
  SelectionDispatch,
  SelectionEvent,
  SelectionEventKind,
  SelectionMode,
  SelectionCommand,
  SelectionNavigationCommand,
  SelectionSnapshot,
  SelectionState,
  SelectionTarget,
} from "./selection.ts";

export function initialSelectedIds(
  items: readonly ControllerItem[],
  options: SelectionControllerOptions,
  mode: SelectionMode,
): readonly string[] {
  if (options.selectedIds !== undefined) {
    return normalizeSelectedIds(items, options.selectedIds, mode, "selection.create");
  }
  if (options.selectedId !== undefined) {
    return options.selectedId === null
      ? Object.freeze([])
      : normalizeSelectedIds(items, [options.selectedId], mode, "selection.create");
  }
  const declared = declaredSelectedIds(items);
  if (declared.length > 0) {
    return mode === "single" ? Object.freeze(declared.slice(0, 1)) : declared;
  }
  const first = firstEnabled(items);
  return first === undefined ? Object.freeze([]) : Object.freeze([first.id]);
}

export function initialActiveId(
  items: readonly ControllerItem[],
  options: SelectionControllerOptions,
  selectedIds: readonly string[],
): string | null {
  if (options.activeId !== undefined) {
    if (options.activeId === null) return null;
    const index = enabledIndex(items, options.activeId);
    if (index < 0) throw new ControllerInputError("activeId must identify an enabled item");
    return items[index]?.id ?? null;
  }
  const selected = selectedIds[0];
  if (selected !== undefined) return selected;
  return firstEnabled(items)?.id ?? null;
}

export function initialAnchorId(
  items: readonly ControllerItem[],
  requested: string | null | undefined,
  selectedIds: readonly string[],
): string | null {
  if (requested !== undefined && requested !== null && validAnchor(items, requested)) {
    return requested;
  }
  return selectedIds[0] ?? null;
}

export function selectionSnapshot(
  items: readonly ControllerItem[],
  requestedActiveId: string | null,
  requestedSelectedIds: readonly string[],
  requestedAnchorId: string | null,
  selectionMode: SelectionMode,
  loop: boolean,
  controlled: boolean,
  revision: bigint,
  base?: SelectionSnapshot,
  requestedFocusedId?: string | null,
): SelectionSnapshot {
  const activeId = validAnchor(items, requestedActiveId) ? requestedActiveId : null;
  const selectedIds = normalizeSelectedIds(
    items,
    requestedSelectedIds,
    selectionMode,
    "selection.snapshot",
  );
  const selectedSet = new Set(selectedIds);
  const selectedIndices: number[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item !== undefined && selectedSet.has(item.id)) selectedIndices.push(index);
  }
  const anchorId =
    requestedAnchorId !== null && validAnchor(items, requestedAnchorId)
      ? requestedAnchorId
      : (selectedIds[0] ?? null);
  const focusedId =
    requestedFocusedId === undefined
      ? activeId
      : requestedFocusedId !== null && validAnchor(items, requestedFocusedId)
        ? requestedFocusedId
        : activeId;
  return Object.freeze({
    ...(base === undefined ? {} : base),
    kind: "selection" as const,
    revision,
    status: "active" as const,
    items,
    activeIndex: activeId === null ? -1 : items.findIndex((item) => item.id === activeId),
    selectedIndices: Object.freeze(selectedIndices),
    activeId,
    focusedId,
    selectedId: selectedIds[0] ?? null,
    selectedIds,
    selectionMode,
    selectionAnchorId: anchorId,
    loop,
    controlled,
  });
}

export function normalizeSelectedIds(
  items: readonly ControllerItem[],
  selectedIds: readonly string[],
  mode: SelectionMode,
  operation: string,
): readonly string[] {
  if (!Array.isArray(selectedIds) || selectedIds.length > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`${operation} selectedIds must be a bounded array`);
  }
  const requested = new Set<string>();
  const normalized: string[] = [];
  for (const id of selectedIds) {
    if (typeof id !== "string" || id.length === 0 || id.length > 256 || requested.has(id)) {
      throw new ControllerInputError(`${operation} selectedIds must contain unique bounded IDs`);
    }
    const index = enabledIndex(items, id);
    if (index < 0) {
      throw new ControllerInputError(`${operation} selectedIds must identify enabled items`);
    }
    requested.add(id);
    normalized.push(id);
    if (mode === "single") break;
  }
  return Object.freeze(normalized);
}

export function validateOptionalTargetId(
  items: readonly ControllerItem[],
  id: string | null,
  operation: string,
): string | null {
  if (id === null) return null;
  if (typeof id !== "string" || id.length === 0 || id.length > 256) {
    throw new ControllerInputError(`${operation} requires a bounded item ID`);
  }
  if (enabledIndex(items, id) < 0) {
    throw new ControllerInputError(`${operation} requires an enabled item ID`);
  }
  return id;
}

function inputTarget(
  input: Extract<ControllerInput, { readonly kind: "command" | "pointer" }>,
): SelectionTarget {
  const itemId = input.itemId ?? input.sourceId;
  return {
    ...(input.index === undefined ? {} : { index: input.index }),
    ...(itemId === undefined ? {} : { itemId }),
  };
}

export function resolveTarget(
  items: readonly ControllerItem[],
  target: SelectionTarget,
  fallbackIndex: number,
  operation: string,
): ControllerResult<number> {
  if (target.itemId !== undefined) {
    if (
      typeof target.itemId !== "string" ||
      target.itemId.length === 0 ||
      target.itemId.length > 256
    ) {
      return failure(invalidInput(operation, "invalid", "a bounded item ID"));
    }
    const index = enabledIndex(items, target.itemId);
    if (index < 0) {
      return failure(invalidInput(operation, target.itemId, "an existing enabled item ID"));
    }
    return success(index);
  }
  if (target.index !== undefined) {
    if (!isFiniteInteger(target.index) || target.index < 0 || target.index >= items.length) {
      return failure(
        invalidInput(operation, String(target.index), "an existing enabled item index"),
      );
    }
    if (items[target.index]?.disabled === true) {
      return failure(invalidInput(operation, String(target.index), "an enabled item index"));
    }
    return success(target.index);
  }
  if (!isFiniteInteger(fallbackIndex) || fallbackIndex < 0 || fallbackIndex >= items.length) {
    return failure(invalidInput(operation, "empty", "an enabled item"));
  }
  if (items[fallbackIndex]?.disabled === true) {
    return failure(invalidInput(operation, String(fallbackIndex), "an enabled item"));
  }
  return success(fallbackIndex);
}

export function nextNavigationIndex(
  snapshot: SelectionSnapshot,
  command: SelectionNavigationCommand,
): ControllerResult<number> {
  const enabled = enabledIndices(snapshot.items);
  if (enabled.length === 0) {
    return failure(invalidInput("selection.move", "empty", "a non-empty enabled item list"));
  }
  if (command.kind === "first") return success(enabled[0] ?? -1);
  if (command.kind === "last") return success(enabled.at(-1) ?? -1);
  const current = enabled.indexOf(snapshot.activeIndex);
  const delta = command.kind === "move" ? command.delta : 0;
  const currentPosition = current < 0 ? (delta > 0 ? -1 : enabled.length) : current;
  const boundedDelta = Math.max(-MAX_CONTROLLER_ITEMS, Math.min(MAX_CONTROLLER_ITEMS, delta));
  const candidate = currentPosition + boundedDelta;
  if (snapshot.loop) {
    const wrapped = ((candidate % enabled.length) + enabled.length) % enabled.length;
    return success(enabled[wrapped] ?? -1);
  }
  return success(enabled[Math.min(Math.max(candidate, 0), enabled.length - 1)] ?? -1);
}

export function selectionRange(
  items: readonly ControllerItem[],
  anchorId: string | null,
  endId: string,
): readonly string[] {
  const endIndex = enabledIndex(items, endId);
  if (endIndex < 0) return Object.freeze([]);
  const anchorIndex = anchorId === null ? endIndex : enabledIndex(items, anchorId);
  const start = Math.min(anchorIndex < 0 ? endIndex : anchorIndex, endIndex);
  const end = Math.max(anchorIndex < 0 ? endIndex : anchorIndex, endIndex);
  const selected: string[] = [];
  for (const item of items.slice(start, end + 1)) {
    if (item.disabled !== true) selected.push(item.id);
  }
  return Object.freeze(selected);
}

export function toggleId(selectedIds: readonly string[], itemId: string): readonly string[] {
  if (selectedIds.includes(itemId)) {
    return Object.freeze(selectedIds.filter((id) => id !== itemId));
  }
  return Object.freeze([...selectedIds, itemId]);
}

export function retainedActiveId(
  items: readonly ControllerItem[],
  activeId: string | null,
  activeIndex: number,
): string | null {
  if (activeId !== null && enabledIndex(items, activeId) >= 0) return activeId;
  const enabled = enabledIndices(items);
  if (enabled.length === 0) return null;
  const nearest = enabled.find((index) => index >= Math.max(0, activeIndex));
  return items[nearest ?? enabled.at(-1) ?? -1]?.id ?? null;
}

export function retainedIds(
  items: readonly ControllerItem[],
  selectedIds: readonly string[],
): readonly string[] {
  const available = new Set(items.filter((item) => item.disabled !== true).map((item) => item.id));
  return Object.freeze(selectedIds.filter((id) => available.has(id)));
}

export function retainedAnchorId(
  items: readonly ControllerItem[],
  anchorId: string | null,
  selectedIds: readonly string[],
): string | null {
  if (selectedIds.length === 0) return null;
  if (anchorId !== null && validAnchor(items, anchorId)) return anchorId;
  return selectedIds[0] ?? null;
}

export function declaredSelectedIds(items: readonly ControllerItem[]): readonly string[] {
  return Object.freeze(
    items.filter((item) => item.disabled !== true && item.selected === true).map((item) => item.id),
  );
}

function firstEnabled(items: readonly ControllerItem[]): ControllerItem | undefined {
  return items.find((item) => item.disabled !== true);
}

export function enabledIndex(items: readonly ControllerItem[], id: string): number {
  const index = items.findIndex((item) => item.id === id);
  return index < 0 || items[index]?.disabled === true ? -1 : index;
}

export function validAnchor(items: readonly ControllerItem[], id: string | null): id is string {
  return id !== null && enabledIndex(items, id) >= 0;
}

export function enabledIds(items: readonly ControllerItem[]): readonly string[] {
  return Object.freeze(items.filter((item) => item.disabled !== true).map((item) => item.id));
}

function enabledIndices(items: readonly ControllerItem[]): readonly number[] {
  const indices: number[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (items[index]?.disabled !== true) indices.push(index);
  }
  return indices;
}

function hasModifier(
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[] | undefined,
  modifier: "alt" | "control" | "meta" | "shift",
): boolean {
  return Array.isArray(modifiers) && modifiers.includes(modifier);
}

export function sameSnapshotContent(left: SelectionSnapshot, right: SelectionSnapshot): boolean {
  return (
    left.activeId === right.activeId &&
    left.focusedId === right.focusedId &&
    left.selectionAnchorId === right.selectionAnchorId &&
    left.selectionMode === right.selectionMode &&
    left.loop === right.loop &&
    left.controlled === right.controlled &&
    sameIds(left.selectedIds, right.selectedIds) &&
    sameItems(left.items, right.items)
  );
}

export function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function sameItems(left: readonly ControllerItem[], right: readonly ControllerItem[]): boolean {
  if (left.length !== right.length) return false;
  return left.every(
    (item, index) =>
      item.id === right[index]?.id &&
      item.label === right[index]?.label &&
      item.disabled === right[index]?.disabled &&
      item.selected === right[index]?.selected &&
      item.submenuDelay === right[index]?.submenuDelay &&
      item.submenuCloseDelay === right[index]?.submenuCloseDelay,
  );
}

function selectionEvent(
  kind: SelectionEventKind,
  itemId: string | null,
  snapshot: SelectionSnapshot,
): SelectionEvent {
  return Object.freeze({
    kind,
    itemId,
    selectedIds: Object.freeze([...snapshot.selectedIds]),
    anchorId: snapshot.selectionAnchorId,
  });
}

export function dispatchResult(
  commandId: string,
  changed: boolean,
  activated: boolean,
  snapshot: SelectionSnapshot,
  eventKind: SelectionEventKind,
  itemId: string | null,
): ControllerResult<SelectionDispatch> {
  return success(
    Object.freeze({
      commandId,
      changed,
      activated,
      snapshot,
      event: selectionEvent(eventKind, itemId, snapshot),
    }),
  );
}

export function commandFor(input: ControllerInput): ControllerResult<SelectionCommand> {
  if (input === null || typeof input !== "object") {
    return failure(invalidInput("selection.dispatch", "invalid", "a selection controller input"));
  }
  if (input.kind === "command") return commandInput(input);
  if (input.kind === "keyboard") return keyboardCommand(input);
  return pointerCommand(input);
}

function commandInput(
  input: Extract<ControllerInput, { readonly kind: "command" }>,
): ControllerResult<SelectionCommand> {
  const toggle = hasModifier(input.modifiers, "control") || hasModifier(input.modifiers, "meta");
  const extend = hasModifier(input.modifiers, "shift");
  const target = inputTarget(input);
  switch (input.commandId) {
    case "selection.next":
      return success({ kind: "move", delta: 1, extend, commandId: input.commandId });
    case "selection.previous":
      return success({ kind: "move", delta: -1, extend, commandId: input.commandId });
    case "selection.first":
      return success({ kind: "first", extend, commandId: input.commandId });
    case "selection.last":
      return success({ kind: "last", extend, commandId: input.commandId });
    case "selection.scroll": {
      const amount = input.amount ?? 0;
      if (!isFiniteInteger(amount) || amount === 0) {
        return failure(
          invalidInput("selection.command", String(amount), "a non-zero integer amount"),
        );
      }
      return success({ kind: "move", delta: amount, extend, commandId: input.commandId });
    }
    case "selection.activate":
      return success({ kind: "activate", target, commandId: input.commandId });
    case "selection.select":
      return success({ kind: "select", target, toggle, extend, commandId: input.commandId });
    case "selection.toggle":
    case "selection.toggle-select":
      return success({
        kind: "select",
        target,
        toggle: true,
        extend: false,
        commandId: input.commandId,
      });
    case "selection.range":
    case "selection.select-range":
      return success({
        kind: "select",
        target,
        toggle: false,
        extend: true,
        commandId: input.commandId,
      });
    case "selection.select-all":
      return success({ kind: "select-all", commandId: input.commandId });
    case "selection.clear":
    case "selection.clear-selection":
      return success({ kind: "clear-selection", commandId: input.commandId });
    default:
      return failure(invalidInput("selection.command", input.commandId, "a selection command"));
  }
}

function keyboardCommand(
  input: Extract<ControllerInput, { readonly kind: "keyboard" }>,
): ControllerResult<SelectionCommand> {
  const shift = hasModifier(input.modifiers, "shift");
  const toggle = hasModifier(input.modifiers, "control") || hasModifier(input.modifiers, "meta");
  const previous = input.key === "ArrowUp" || input.key === "k";
  const next = input.key === "ArrowDown" || input.key === "j";
  if (previous && !toggle) {
    return success({ kind: "move", delta: -1, extend: shift, commandId: "selection.previous" });
  }
  if (next && !toggle) {
    return success({ kind: "move", delta: 1, extend: shift, commandId: "selection.next" });
  }
  if (input.key === "Home") {
    return success({ kind: "first", extend: shift, commandId: "selection.first" });
  }
  if (input.key === "End") {
    return success({ kind: "last", extend: shift, commandId: "selection.last" });
  }
  if (input.key === "Enter") {
    return success({ kind: "activate", target: {}, commandId: "selection.activate" });
  }
  if (input.key === " ") {
    return success({
      kind: "select",
      target: {},
      toggle,
      extend: shift,
      commandId: "selection.select",
    });
  }
  if ((input.key === "a" || input.key === "A") && toggle) {
    return success({ kind: "select-all", commandId: "selection.select-all" });
  }
  return failure(invalidInput("selection.keyboard", input.key, "a supported selection key"));
}

function pointerCommand(
  input: Extract<ControllerInput, { readonly kind: "pointer" }>,
): ControllerResult<SelectionCommand> {
  const toggle = hasModifier(input.modifiers, "control") || hasModifier(input.modifiers, "meta");
  const extend = hasModifier(input.modifiers, "shift");
  if (input.gesture === "activate") {
    return success({
      kind: "select",
      target: inputTarget(input),
      toggle,
      extend,
      commandId: "selection.select",
    });
  }
  if (input.gesture === "scroll") {
    const delta = input.delta ?? 0;
    if (!isFiniteInteger(delta) || delta === 0) {
      return failure(invalidInput("selection.pointer", String(delta), "a non-zero integer delta"));
    }
    return success({
      kind: "move",
      delta,
      extend,
      commandId: delta > 0 ? "selection.next" : "selection.previous",
    });
  }
  return failure(invalidInput("selection.pointer", input.gesture, "activate or scroll"));
}

/** Selected IDs after items change: kept IDs, else the explicit/declared/active fallbacks. */
export function selectedIdsAfterItemsChange(
  retained: readonly string[],
  selectionExplicit: boolean,
  declared: readonly string[],
  activeId: string | null,
): readonly string[] {
  if (retained.length > 0) return retained;
  if (selectionExplicit) return Object.freeze([]);
  if (declared.length > 0) return declared;
  return activeId === null ? Object.freeze([]) : Object.freeze([activeId]);
}

/** Selected IDs a controlled state update asks for; `fallback` applies when it names none. */
export function selectedIdsFromState(
  items: readonly ControllerItem[],
  state: SelectionState,
  mode: SelectionMode,
  fallback: readonly string[],
  operation: string,
): readonly string[] {
  if (state.selectedIds !== undefined) {
    return normalizeSelectedIds(items, state.selectedIds, mode, operation);
  }
  if (state.selectedId === undefined) return fallback;
  if (state.selectedId === null) return Object.freeze([]);
  return normalizeSelectedIds(items, [state.selectedId], mode, operation);
}
