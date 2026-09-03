import type {
  ControllerInput,
  SelectionController,
  VirtualizationController,
} from "@sytui/controllers";
import type { UIPartStyle } from "./component-types.ts";
import type { VirtualizedListOptions } from "./virtualized-list.ts";

export type VirtualizedListKey = string | number | bigint;

/** Stable selection state projected by identity. */
export interface VirtualizedListSelectionState {
  readonly activeId?: VirtualizedListKey | null;
  readonly focusedId?: VirtualizedListKey | null;
  readonly selectedId?: VirtualizedListKey | null;
  readonly selectedIds?: readonly VirtualizedListKey[];
  readonly selectionAnchorId?: VirtualizedListKey | null;
}

export interface VirtualizedListPartStyles {
  readonly root?: UIPartStyle;
  readonly viewport?: UIPartStyle;
  readonly item?: UIPartStyle;
  readonly placeholder?: UIPartStyle;
}

export type VirtualizedListController = VirtualizationController | SelectionController;

export interface ResolvedVirtualizedListSelection {
  readonly activeId: string | null;
  readonly focusedId: string | null;
  readonly selectedIds: readonly string[];
  readonly selectionAnchorId: string | null;
}

export function virtualizationControllerFrom(
  controller: VirtualizedListController | undefined,
): VirtualizationController | undefined {
  return isVirtualizationController(controller) ? controller : undefined;
}

function isVirtualizationController(
  value: VirtualizedListController | undefined,
): value is VirtualizationController {
  return value !== undefined && value.snapshot.kind === "virtualization";
}

export function selectionControllerFrom(
  selection: VirtualizedListOptions<unknown>["selection"],
  controller: VirtualizedListController | undefined,
): SelectionController | undefined {
  if (selection !== undefined && isSelectionController(selection)) return selection;
  if (controller !== undefined && isSelectionController(controller)) return controller;
  return undefined;
}

function isSelectionController(value: unknown): value is SelectionController {
  if (value === null || typeof value !== "object" || !("snapshot" in value)) return false;
  const snapshot = value.snapshot;
  return (
    snapshot !== null &&
    typeof snapshot === "object" &&
    "kind" in snapshot &&
    snapshot.kind === "selection"
  );
}

export function resolveSelection<Item>(
  options: VirtualizedListOptions<Item>,
  controller: SelectionController | undefined,
): ResolvedVirtualizedListSelection | undefined {
  const candidate = selectionCandidate(options, controller);
  if (!selectionStateProvided(options, candidate)) return undefined;
  const selectedIds = selectionIds(options, candidate);
  const activeId = preferredSelectionId(
    options.activeId,
    candidate?.activeId ?? selectedIds[0] ?? null,
  );
  const focusedId = preferredSelectionId(options.focusedId, candidate?.focusedId ?? activeId);
  const selectionAnchorId = preferredSelectionId(
    options.selectionAnchorId,
    candidate?.selectionAnchorId,
  );
  return Object.freeze({
    activeId: normalizeSelectionId(activeId),
    focusedId: normalizeSelectionId(focusedId),
    selectedIds: Object.freeze(selectedIds.map((id) => String(id))),
    selectionAnchorId: normalizeSelectionId(selectionAnchorId),
  });
}

function selectionCandidate<Item>(
  options: VirtualizedListOptions<Item>,
  controller: SelectionController | undefined,
): VirtualizedListSelectionState | undefined {
  if (controller !== undefined) return controller.snapshot;
  if (options.selection !== undefined && isSelectionController(options.selection)) {
    return options.selection.snapshot;
  }
  return options.selection;
}

function selectionStateProvided<Item>(
  options: VirtualizedListOptions<Item>,
  candidate: VirtualizedListSelectionState | undefined,
): boolean {
  return (
    candidate !== undefined ||
    options.activeId !== undefined ||
    options.focusedId !== undefined ||
    options.selectedId !== undefined ||
    options.selectedIds !== undefined ||
    options.selectionAnchorId !== undefined
  );
}

function preferredSelectionId(
  explicit: VirtualizedListKey | null | undefined,
  fallback: VirtualizedListKey | null | undefined,
): VirtualizedListKey | null {
  return explicit === undefined ? (fallback ?? null) : explicit;
}

function selectionIds<Item>(
  options: VirtualizedListOptions<Item>,
  candidate: VirtualizedListSelectionState | undefined,
): readonly VirtualizedListKey[] {
  if (options.selectedIds !== undefined) return options.selectedIds;
  if (options.selectedId !== undefined) {
    return options.selectedId === null ? [] : [options.selectedId];
  }
  if (candidate?.selectedIds !== undefined) return candidate.selectedIds;
  if (candidate?.selectedId === undefined || candidate.selectedId === null) return [];
  return [candidate.selectedId];
}

function normalizeSelectionId(value: VirtualizedListKey | null): string | null {
  return value === null ? null : String(value);
}

export function selectionInput(input: ControllerInput): boolean {
  if (input.kind === "command") return input.commandId.startsWith("selection.");
  if (input.kind === "pointer") return input.gesture === "activate" || input.gesture === "scroll";
  return ["ArrowUp", "ArrowDown", "k", "j", "Home", "End", "Enter", " "].includes(input.key);
}
