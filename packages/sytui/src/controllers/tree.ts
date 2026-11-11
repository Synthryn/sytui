import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import {
  adjacentEnabled,
  createSnapshot,
  describeTreeCause,
  firstChildIndex,
  firstEnabled,
  lastEnabled,
  readTreeRows,
  sameSnapshotContent,
  selectedIdsFromItems,
  targetIndex,
  treeCommand,
  typeaheadIndex,
  updateExpanded,
  updateTreeItem,
  validateTreeItems,
  visibleIndex,
  type TreeCommand,
  type TreeMutation,
} from "./tree-model.ts";

export { MAX_TREE_DEPTH, MAX_TREE_READ_ROWS } from "./tree-model.ts";

export type TreeLoadState = "ready" | "unloaded" | "loading" | "error";

export type TreeItemState =
  | TreeLoadState
  | Readonly<{
      readonly kind: TreeLoadState;
      readonly message?: string;
    }>;

export interface TreeControllerItem {
  readonly id: string;
  readonly label: string;
  readonly children?: readonly TreeControllerItem[];
  readonly hasChildren?: boolean;
  readonly expanded?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly state?: TreeItemState;
  readonly loadState?: TreeLoadState;
  readonly loading?: boolean;
  readonly error?: string;
}

export interface TreeVisibleItem {
  readonly id: string;
  readonly label: string;
  readonly depth: number;
  readonly parentId: string | null;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly state: TreeLoadState;
  readonly loadState: TreeLoadState;
  readonly status: TreeLoadState;
  readonly error: string | null;
}

export interface TreeSnapshot extends ControllerSnapshot {
  readonly kind: "tree";
  readonly items: readonly TreeControllerItem[];
  readonly visibleItems: readonly TreeVisibleItem[];
  readonly visibleCount: number;
  readonly activeIndex: number;
  readonly activeId: string | null;
  readonly focusedId: string | null;
  readonly selectedId: string | null;
  readonly selectedIds: readonly string[];
  readonly selectionMode: "single" | "multiple";
  readonly selectionAnchorId: string | null;
}

export interface TreeVisibleRows {
  readonly start: number;
  readonly end: number;
  readonly total: number;
  readonly rows: readonly TreeVisibleItem[];
  readonly complete: boolean;
}

export interface TreeControllerOptions {
  readonly items: readonly TreeControllerItem[];
  readonly activeId?: string;
  readonly selectedId?: string;
  readonly selectedIds?: readonly string[];
  readonly selectionMode?: "single" | "multiple";
}

/** A bounded tree state machine with semantic focus and structural navigation. */
export class TreeController extends ControllerBase<TreeSnapshot> {
  constructor(options: TreeControllerOptions) {
    if (options === null || typeof options !== "object") {
      throw new ControllerInputError("tree options must be an object");
    }
    const items = validateTreeItems(options.items);
    const selectionMode = options.selectionMode ?? "single";
    if (selectionMode !== "single" && selectionMode !== "multiple") {
      throw new ControllerInputError("selectionMode must be single or multiple");
    }
    const selectedId = initialSelectedId(items, options.selectedId);
    const selectedIds =
      options.selectedIds ?? (selectedId === undefined ? undefined : [selectedId]);
    validateSelectedIds(items, selectedIds);
    super(createSnapshot(items, options.activeId, selectedId, 0n, selectionMode, selectedIds));
  }

  setItems(items: readonly TreeControllerItem[]): ControllerResult<TreeSnapshot> {
    const active = this.active("tree.set-items");
    if (!active.ok) return active;
    try {
      const normalized = validateTreeItems(items);
      const selectedIds = retainedSelectedIds(normalized, this.snapshot.selectedIds);
      const next = createSnapshot(
        normalized,
        this.snapshot.activeId ?? undefined,
        selectedIds[0],
        this.nextRevision(),
        this.snapshot.selectionMode,
        selectedIds,
        this.snapshot.selectionAnchorId ?? undefined,
      );
      if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
      return this.commit(next);
    } catch (cause: unknown) {
      return failure(
        invalidInput("tree.set-items", describeTreeCause(cause), "bounded unique tree items"),
      );
    }
  }

  setSelectionMode(mode: "single" | "multiple"): ControllerResult<TreeSnapshot> {
    const active = this.active("tree.set-selection-mode");
    if (!active.ok) return active;
    if (mode !== "single" && mode !== "multiple") {
      return failure(invalidInput("tree.set-selection-mode", String(mode), "single or multiple"));
    }
    const selectedIds =
      mode === "single" ? this.snapshot.selectedIds.slice(0, 1) : this.snapshot.selectedIds;
    const next = createSnapshot(
      this.snapshot.items,
      this.snapshot.activeId ?? undefined,
      selectedIds[0],
      this.nextRevision(),
      mode,
      selectedIds,
      this.snapshot.selectionAnchorId ?? undefined,
    );
    if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
    return this.commit(next);
  }

  setSelectedIds(selectedIds: readonly string[]): ControllerResult<TreeSnapshot> {
    const active = this.active("tree.set-selection");
    if (!active.ok) return active;
    if (!isSelectedIdList(selectedIds)) {
      return failure(invalidInput("tree.set-selection", "invalid", "an array of enabled IDs"));
    }
    try {
      validateSelectedIds(this.snapshot.items, selectedIds);
      const firstSelectedId: string | undefined =
        selectedIds.length === 0 ? undefined : selectedIds[0];
      const next = createSnapshot(
        this.snapshot.items,
        this.snapshot.activeId ?? undefined,
        firstSelectedId,
        this.nextRevision(),
        this.snapshot.selectionMode,
        selectedIds,
        firstSelectedId,
      );
      if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
      return this.commit(next);
    } catch (cause: unknown) {
      return failure(
        invalidInput("tree.set-selection", describeTreeCause(cause), "enabled tree item IDs"),
      );
    }
  }

  focus(itemId: string): ControllerResult<TreeSnapshot> {
    const active = this.active("tree.focus");
    if (!active.ok) return active;
    const index = this.snapshot.visibleItems.findIndex((item) => item.id === itemId);
    const item = this.snapshot.visibleItems[index];
    if (index < 0 || item === undefined || item.disabled) {
      return failure(invalidInput("tree.focus", itemId, "an enabled visible tree item ID"));
    }
    if (this.snapshot.activeId === itemId) return success(this.snapshot);
    const next = createSnapshot(
      this.snapshot.items,
      itemId,
      this.snapshot.selectedId ?? undefined,
      this.nextRevision(),
      this.snapshot.selectionMode,
      this.snapshot.selectedIds,
      this.snapshot.selectionAnchorId ?? undefined,
    );
    return this.commit(next);
  }

  /** Returns at most MAX_TREE_READ_ROWS materialized rows from the projection. */
  readRows(start: number, limit: number): ControllerResult<TreeVisibleRows> {
    return this.readVisibleRows(start, limit);
  }

  readVisibleRows(start: number, limit: number): ControllerResult<TreeVisibleRows> {
    const active = this.active("tree.read-rows");
    if (!active.ok) return active;
    return readTreeRows(this.snapshot, start, limit, "tree.read-rows");
  }

  setItemState(
    itemId: string,
    state: TreeItemState,
    error?: string,
  ): ControllerResult<TreeSnapshot> {
    const active = this.active("tree.set-item-state");
    if (!active.ok) return active;
    if (!validTreeItemStateInput(state)) {
      return failure(invalidInput("tree.set-item-state", "invalid", "a bounded tree item state"));
    }
    if (
      error !== undefined &&
      (typeof error !== "string" || error.length === 0 || error.length > 65_536)
    ) {
      return failure(invalidInput("tree.set-item-state", "invalid error", "a bounded error"));
    }
    const nextState = stateKind(state);
    const nextError =
      nextState === "error"
        ? (error ?? stateMessage(state) ?? "unable to load tree item")
        : undefined;
    const updated = updateTreeItem(this.snapshot.items, itemId, (item) =>
      Object.freeze({
        ...item,
        loadState: nextState,
        loading: nextState === "loading" ? true : undefined,
        ...(nextError === undefined ? { error: undefined } : { error: nextError }),
      }),
    );
    if (!updated.changed) {
      return failure(invalidInput("tree.set-item-state", itemId, "an existing tree item ID"));
    }
    return this.commitItems(updated.items, "tree.set-item-state");
  }

  setLoading(itemId: string): ControllerResult<TreeSnapshot> {
    return this.setItemState(itemId, "loading");
  }

  setError(itemId: string, error: string): ControllerResult<TreeSnapshot> {
    return this.setItemState(itemId, "error", error);
  }

  /** Installs a lazy result and clears a previous loading/error state. */
  setChildren(
    itemId: string,
    children: readonly TreeControllerItem[],
  ): ControllerResult<TreeSnapshot> {
    const active = this.active("tree.set-children");
    if (!active.ok) return active;
    try {
      const normalizedChildren = validateTreeItems(children);
      const updated = updateTreeItem(this.snapshot.items, itemId, (item) =>
        Object.freeze({
          ...item,
          children: normalizedChildren,
          hasChildren: true,
          loadState: "ready" as const,
          loading: undefined,
          error: undefined,
        }),
      );
      if (!updated.changed) {
        return failure(invalidInput("tree.set-children", itemId, "an existing tree item ID"));
      }
      const checked = validateTreeItems(updated.items);
      return this.commitItems(checked, "tree.set-children");
    } catch (cause: unknown) {
      return failure(
        invalidInput("tree.set-children", describeTreeCause(cause), "bounded unique child items"),
      );
    }
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TreeSnapshot>> {
    const active = this.active("tree.dispatch");
    if (!active.ok) return active;
    const commandResult = treeCommand(input);
    if (!commandResult.ok) return commandResult;
    const command = commandResult.value;
    const targetResult = targetIndex(input, this.snapshot.visibleItems);
    if (!targetResult.ok) return targetResult;
    const mutation = this.mutate(command, targetResult.value);
    if (!mutation.ok) return mutation;
    if (!mutation.value.changed) {
      return success(
        Object.freeze({
          commandId: command.commandId,
          changed: false,
          activated: mutation.value.activated,
          snapshot: this.snapshot,
        }),
      );
    }
    const next = createSnapshot(
      mutation.value.items,
      mutation.value.activeId ?? undefined,
      mutation.value.selectedIds[0],
      this.nextRevision(),
      this.snapshot.selectionMode,
      mutation.value.selectedIds,
      mutation.value.selectionAnchorId ?? undefined,
    );
    const committed = this.commit(next);
    if (!committed.ok) return committed;
    return success(
      Object.freeze({
        commandId: command.commandId,
        changed: true,
        activated: mutation.value.activated,
        snapshot: committed.value,
      }),
    );
  }

  private mutate(
    command: TreeCommand,
    targetIndexValue: number | undefined,
  ): ControllerResult<TreeMutation> {
    if (command.kind === "select-all") {
      const selectedIds = this.snapshot.visibleItems
        .filter((item) => !item.disabled)
        .map((item) => item.id);
      const boundedSelectedIds =
        this.snapshot.selectionMode === "single" ? selectedIds.slice(0, 1) : selectedIds;
      return success({
        items: this.snapshot.items,
        activeId: this.snapshot.activeId,
        selectedIds: boundedSelectedIds,
        selectionAnchorId: this.snapshot.selectionAnchorId,
        changed: !sameIds(this.snapshot.selectedIds, boundedSelectedIds),
        activated: false,
      });
    }
    if (command.kind === "clear-selection") {
      return success({
        items: this.snapshot.items,
        activeId: this.snapshot.activeId,
        selectedIds: [],
        selectionAnchorId: null,
        changed: this.snapshot.selectedIds.length > 0,
        activated: false,
      });
    }
    const current = this.snapshot;
    const activeIndex = targetIndexValue ?? current.activeIndex;
    if (activeIndex < 0 || activeIndex >= current.visibleItems.length) {
      return failure(invalidInput("tree.dispatch", "empty", "a visible enabled tree item"));
    }
    const target = current.visibleItems[activeIndex];
    if (target === undefined || target.disabled) {
      return failure(
        invalidInput("tree.dispatch", String(activeIndex), "a visible enabled tree item"),
      );
    }
    const activeId = target.id;
    const selection = this.mutateSelection(command, activeIndex, activeId);
    if (selection !== undefined) return selection;
    return this.mutateStructural(command, activeIndex, target, activeId);
  }

  private mutateSelection(
    command: TreeCommand,
    activeIndex: number,
    activeId: string,
  ): ControllerResult<TreeMutation> | undefined {
    const current = this.snapshot;
    if (command.kind === "activate") {
      const selectedIds = [activeId];
      return success({
        items: current.items,
        activeId,
        selectedIds,
        selectionAnchorId: activeId,
        changed: current.activeId !== activeId || !sameIds(current.selectedIds, selectedIds),
        activated: true,
      });
    }
    if (command.kind !== "select") return undefined;
    const selectedIds = selectionForTarget(current, activeIndex, command.toggle, command.extend);
    const anchor =
      command.extend && current.selectionAnchorId !== null ? current.selectionAnchorId : activeId;
    return success({
      items: current.items,
      activeId,
      selectedIds,
      selectionAnchorId: anchor,
      changed:
        current.activeId !== activeId ||
        !sameIds(current.selectedIds, selectedIds) ||
        current.selectionAnchorId !== anchor,
      activated: false,
    });
  }

  private mutateStructural(
    command: TreeCommand,
    activeIndex: number,
    target: TreeSnapshot["visibleItems"][number],
    activeId: string,
  ): ControllerResult<TreeMutation> {
    const current = this.snapshot;
    if (command.kind === "first" || command.kind === "last") {
      const nextIndex =
        command.kind === "first"
          ? firstEnabled(current.visibleItems)
          : lastEnabled(current.visibleItems);
      return this.moveTo(nextIndex, false);
    }
    if (command.kind === "move") {
      const nextIndex = adjacentEnabled(current.visibleItems, activeIndex, command.delta);
      return this.moveTo(nextIndex, command.extend);
    }
    if (command.kind === "typeahead") {
      const nextIndex = typeaheadIndex(current.visibleItems, activeIndex, command.text);
      return nextIndex < 0 ? this.noop(activeId) : this.moveTo(nextIndex, false);
    }
    if (command.kind === "parent") {
      if (target.hasChildren && target.expanded)
        return this.setExpanded(target.id, false, activeId);
      const parentIndex =
        target.parentId === null ? -1 : visibleIndex(current.visibleItems, target.parentId);
      return parentIndex < 0 ? this.noop(activeId) : this.moveTo(parentIndex, false);
    }
    if (command.kind === "child") {
      if (!target.hasChildren) return this.noop(activeId);
      if (!target.expanded) return this.setExpanded(target.id, true, activeId);
      const childIndex = firstChildIndex(current.visibleItems, activeIndex, target.id);
      return childIndex < 0 ? this.noop(activeId) : this.moveTo(childIndex, false);
    }
    if (command.kind === "toggle") {
      return target.hasChildren
        ? this.setExpanded(target.id, !target.expanded, activeId)
        : this.noop(activeId);
    }
    if (command.kind === "expand") {
      return target.hasChildren && !target.expanded
        ? this.setExpanded(target.id, true, activeId)
        : this.noop(activeId);
    }
    return target.hasChildren && target.expanded
      ? this.setExpanded(target.id, false, activeId)
      : this.noop(activeId);
  }

  private moveTo(index: number, extend: boolean): ControllerResult<TreeMutation> {
    if (index < 0 || index >= this.snapshot.visibleItems.length) return this.noop();
    const item = this.snapshot.visibleItems[index];
    if (item === undefined || item.disabled) return this.noop();
    const selectedIds = extend ? selectionRange(this.snapshot, index) : this.snapshot.selectedIds;
    return success({
      items: this.snapshot.items,
      activeId: item.id,
      selectedIds,
      selectionAnchorId: extend
        ? (this.snapshot.selectionAnchorId ?? this.snapshot.activeId)
        : this.snapshot.selectionAnchorId,
      changed:
        this.snapshot.activeId !== item.id || !sameIds(this.snapshot.selectedIds, selectedIds),
      activated: false,
    });
  }

  private setExpanded(
    id: string,
    expanded: boolean,
    activeId: string,
  ): ControllerResult<TreeMutation> {
    const updated = updateExpanded(this.snapshot.items, id, expanded);
    if (!updated.changed) return this.noop(activeId);
    return success({
      items: updated.items,
      activeId,
      selectedIds: this.snapshot.selectedIds,
      selectionAnchorId: this.snapshot.selectionAnchorId,
      changed: true,
      activated: false,
    });
  }

  private noop(activeId: string | null = this.snapshot.activeId): ControllerResult<TreeMutation> {
    return success({
      items: this.snapshot.items,
      activeId,
      selectedIds: this.snapshot.selectedIds,
      selectionAnchorId: this.snapshot.selectionAnchorId,
      changed: this.snapshot.activeId !== activeId,
      activated: false,
    });
  }

  private commitItems(
    items: readonly TreeControllerItem[],
    operation: string,
  ): ControllerResult<TreeSnapshot> {
    const next = createSnapshot(
      items,
      this.snapshot.activeId ?? undefined,
      this.snapshot.selectedIds[0],
      this.nextRevision(),
      this.snapshot.selectionMode,
      retainedSelectedIds(items, this.snapshot.selectedIds),
      this.snapshot.selectionAnchorId ?? undefined,
    );
    if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
    const committed = this.commit(next);
    if (!committed.ok)
      return failure(invalidInput(operation, committed.error.code, "an active tree"));
    return committed;
  }
}

function initialSelectedId(
  items: readonly TreeControllerItem[],
  requested: string | undefined,
): string | undefined {
  if (requested !== undefined) {
    const item = findItem(items, requested);
    if (item === undefined || item.disabled === true) {
      throw new ControllerInputError("selectedId must identify an enabled tree item");
    }
    return requested;
  }
  return selectedIdsFromItems(items)[0];
}

function validateSelectedIds(
  items: readonly TreeControllerItem[],
  selectedIds: readonly string[] | undefined,
): void {
  if (selectedIds === undefined) return;
  if (!Array.isArray(selectedIds) || selectedIds.length > 65_536) {
    throw new ControllerInputError("selectedIds must be a bounded array");
  }
  const seen = new Set<string>();
  for (const id of selectedIds) {
    if (typeof id !== "string" || id.length === 0 || id.length > 256 || seen.has(id)) {
      throw new ControllerInputError("selectedIds must contain unique bounded IDs");
    }
    const item = findItem(items, id);
    if (item === undefined || item.disabled === true) {
      throw new ControllerInputError("selectedIds must identify enabled tree items");
    }
    seen.add(id);
  }
}

function retainedSelectedIds(
  items: readonly TreeControllerItem[],
  selectedIds: readonly string[],
): readonly string[] {
  const retained: string[] = [];
  for (const id of selectedIds) {
    const item = findItem(items, id);
    if (item !== undefined && item.disabled !== true) retained.push(id);
  }
  if (retained.length > 0) return retained;
  return selectedIdsFromItems(items);
}

function findItem(
  items: readonly TreeControllerItem[],
  id: string,
): TreeControllerItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    if (item.children !== undefined) {
      const found = findItem(item.children, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function isSelectedIdList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((id): id is string => typeof id === "string");
}

function selectionForTarget(
  snapshot: TreeSnapshot,
  index: number,
  toggle: boolean,
  extend: boolean,
): readonly string[] {
  const target = snapshot.visibleItems[index];
  if (target === undefined) return snapshot.selectedIds;
  if (snapshot.selectionMode === "single") return [target.id];
  if (extend) return selectionRange(snapshot, index);
  if (!toggle) return [target.id];
  if (snapshot.selectedIds.includes(target.id)) {
    return Object.freeze(snapshot.selectedIds.filter((id) => id !== target.id));
  }
  return Object.freeze([...snapshot.selectedIds, target.id]);
}

function selectionRange(snapshot: TreeSnapshot, endIndex: number): readonly string[] {
  if (snapshot.selectionMode === "single") {
    const target = snapshot.visibleItems[endIndex];
    return target === undefined ? snapshot.selectedIds : [target.id];
  }
  const anchorId = snapshot.selectionAnchorId ?? snapshot.activeId;
  const anchorIndex =
    anchorId === null ? endIndex : snapshot.visibleItems.findIndex((item) => item.id === anchorId);
  const start = Math.min(anchorIndex < 0 ? endIndex : anchorIndex, endIndex);
  const end = Math.max(anchorIndex < 0 ? endIndex : anchorIndex, endIndex);
  return Object.freeze(
    snapshot.visibleItems
      .slice(start, end + 1)
      .filter((item) => !item.disabled)
      .map((item) => item.id),
  );
}

function validTreeItemStateInput(state: TreeItemState): boolean {
  if (typeof state === "string")
    return state === "ready" || state === "unloaded" || state === "loading" || state === "error";
  return (
    state !== null &&
    typeof state === "object" &&
    (state.kind === "ready" ||
      state.kind === "unloaded" ||
      state.kind === "loading" ||
      state.kind === "error") &&
    (state.message === undefined ||
      (typeof state.message === "string" && state.message.length <= 65_536))
  );
}

function stateKind(state: TreeItemState): TreeLoadState {
  return typeof state === "string" ? state : state.kind;
}

function stateMessage(state: TreeItemState): string | undefined {
  return typeof state === "string" ? undefined : state.message;
}
