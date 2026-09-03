import {
  ControllerBase,
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerItem,
  type ControllerResult,
  type ControllerSnapshot,
  validateItems,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";
import {
  commandFor,
  declaredSelectedIds,
  dispatchResult,
  enabledIds,
  enabledIndex,
  initialActiveId,
  initialAnchorId,
  initialSelectedIds,
  nextNavigationIndex,
  normalizeSelectedIds,
  retainedActiveId,
  retainedAnchorId,
  retainedIds,
  resolveTarget,
  sameSnapshotContent,
  selectionRange,
  selectionSnapshot,
  toggleId,
  validAnchor,
  validateOptionalTargetId,
} from "./selection-model.ts";

export type SelectionMode = "single" | "multiple";

export type SelectionEventKind = "focus" | "select" | "toggle" | "range" | "clear" | "activate";

/** The bounded semantic result emitted by every successful selection input. */
export interface SelectionEvent {
  readonly kind: SelectionEventKind;
  readonly itemId: string | null;
  readonly selectedIds: readonly string[];
  readonly anchorId: string | null;
}

export interface SelectionDispatch extends ControllerDispatch<SelectionSnapshot> {
  readonly event?: SelectionEvent;
}

export type SelectionTarget = Readonly<{
  readonly index?: number;
  readonly itemId?: string;
}>;

export type SelectionCommand =
  | Readonly<{
      readonly kind: "move";
      readonly delta: number;
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "first"; readonly extend: boolean; readonly commandId: string }>
  | Readonly<{ readonly kind: "last"; readonly extend: boolean; readonly commandId: string }>
  | Readonly<{
      readonly kind: "select";
      readonly target: SelectionTarget;
      readonly toggle: boolean;
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "select-all"; readonly commandId: string }>
  | Readonly<{ readonly kind: "clear-selection"; readonly commandId: string }>
  | Readonly<{
      readonly kind: "activate";
      readonly target: SelectionTarget;
      readonly commandId: string;
    }>;

export type SelectionNavigationCommand =
  | Readonly<{
      readonly kind: "move";
      readonly delta: number;
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "first"; readonly extend: boolean; readonly commandId: string }>
  | Readonly<{ readonly kind: "last"; readonly extend: boolean; readonly commandId: string }>;

export interface SelectionSnapshot extends ControllerSnapshot {
  readonly kind: "selection";
  readonly items: readonly ControllerItem[];
  /** Compatibility projection. Selection identity is carried by activeId. */
  readonly activeIndex: number;
  /** Compatibility projection. Selection identity is carried by selectedIds. */
  readonly selectedIndices: readonly number[];
  readonly activeId: string | null;
  readonly focusedId: string | null;
  readonly selectedId: string | null;
  readonly selectedIds: readonly string[];
  readonly selectionMode: SelectionMode;
  readonly selectionAnchorId: string | null;
  readonly loop: boolean;
  readonly controlled: boolean;
}

export interface SelectionState {
  readonly activeId?: string | null;
  readonly selectedId?: string | null;
  readonly selectedIds?: readonly string[];
  readonly selectionAnchorId?: string | null;
}

export interface SelectionControllerOptions extends SelectionState {
  readonly items: readonly ControllerItem[];
  /** @deprecated Use activeId and selectedId(s), which survive reordering. */
  readonly selectedIndex?: number;
  readonly selectionMode?: SelectionMode;
  /** Short alias accepted by headless callers. */
  readonly mode?: SelectionMode;
  readonly loop?: boolean;
  /** Controlled callers reconcile state with setState/setSelectedIds. */
  readonly controlled?: boolean;
}

export class SelectionController extends ControllerBase<SelectionSnapshot> {
  #selectionExplicit: boolean;

  constructor(options: SelectionControllerOptions) {
    if (options === null || typeof options !== "object") {
      throw new ControllerInputError("selection options must be an object");
    }
    const items = validateItems(options.items);
    const selectionMode = options.selectionMode ?? options.mode ?? "single";
    if (selectionMode !== "single" && selectionMode !== "multiple") {
      throw new ControllerInputError("selectionMode must be single or multiple");
    }
    if (options.loop !== undefined && typeof options.loop !== "boolean") {
      throw new ControllerInputError("loop must be boolean");
    }
    if (options.controlled !== undefined && typeof options.controlled !== "boolean") {
      throw new ControllerInputError("controlled must be boolean");
    }

    const explicitSelection =
      options.selectedIds !== undefined ||
      options.selectedId !== undefined ||
      options.selectedIndex !== undefined;
    const selectedIds = initialSelectedIds(items, options, selectionMode);
    const activeId = initialActiveId(items, options, selectedIds);
    const anchorId = initialAnchorId(items, options.selectionAnchorId, selectedIds);
    super(
      selectionSnapshot(
        items,
        activeId,
        selectedIds,
        anchorId,
        selectionMode,
        options.loop ?? false,
        options.controlled ?? false,
        0n,
      ),
    );
    this.#selectionExplicit = explicitSelection || options.controlled === true;
  }

  setItems(items: readonly ControllerItem[]): ControllerResult<SelectionSnapshot> {
    const active = this.active("selection.set-items");
    if (!active.ok) return active;
    try {
      const normalized = validateItems(items);
      const activeId = retainedActiveId(
        normalized,
        this.snapshot.activeId,
        this.snapshot.activeIndex,
      );
      const retained = retainedIds(normalized, this.snapshot.selectedIds);
      const declared = declaredSelectedIds(normalized);
      const selectedIds =
        retained.length > 0
          ? retained
          : this.#selectionExplicit
            ? Object.freeze([])
            : declared.length > 0
              ? declared
              : activeId === null
                ? Object.freeze([])
                : Object.freeze([activeId]);
      const anchorId = retainedAnchorId(normalized, this.snapshot.selectionAnchorId, selectedIds);
      const next = selectionSnapshot(
        normalized,
        activeId,
        selectedIds,
        anchorId,
        this.snapshot.selectionMode,
        this.snapshot.loop,
        this.snapshot.controlled,
        this.nextRevision(),
        this.snapshot,
      );
      if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
      return this.commit(next);
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          "selection.set-items",
          describeCause(cause),
          `at most ${MAX_CONTROLLER_ITEMS} unique bounded items`,
        ),
      );
    }
  }

  setSelectionMode(mode: SelectionMode): ControllerResult<SelectionSnapshot> {
    const active = this.active("selection.set-selection-mode");
    if (!active.ok) return active;
    if (mode !== "single" && mode !== "multiple") {
      return failure(
        invalidInput("selection.set-selection-mode", String(mode), "single or multiple"),
      );
    }
    if (mode === this.snapshot.selectionMode) return success(this.snapshot);
    const selectedIds =
      mode === "single" ? this.snapshot.selectedIds.slice(0, 1) : this.snapshot.selectedIds;
    const anchorId = retainedAnchorId(
      this.snapshot.items,
      this.snapshot.selectionAnchorId,
      selectedIds,
    );
    const next = selectionSnapshot(
      this.snapshot.items,
      this.snapshot.activeId,
      selectedIds,
      anchorId,
      mode,
      this.snapshot.loop,
      this.snapshot.controlled,
      this.nextRevision(),
      this.snapshot,
    );
    this.#selectionExplicit = true;
    return this.commit(next);
  }

  setSelectedIds(selectedIds: readonly string[]): ControllerResult<SelectionSnapshot> {
    return this.setState({ selectedIds });
  }

  /** Reconciles externally controlled active, selected, and anchor IDs atomically. */
  setState(state: SelectionState): ControllerResult<SelectionSnapshot> {
    const active = this.active("selection.set-state");
    if (!active.ok) return active;
    if (state === null || typeof state !== "object") {
      return failure(invalidInput("selection.set-state", "invalid", "a selection state object"));
    }
    try {
      const activeId =
        state.activeId === undefined
          ? this.snapshot.activeId
          : validateOptionalTargetId(this.snapshot.items, state.activeId, "selection.set-state");
      const selectedIds =
        state.selectedIds !== undefined
          ? normalizeSelectedIds(
              this.snapshot.items,
              state.selectedIds,
              this.snapshot.selectionMode,
              "selection.set-state",
            )
          : state.selectedId === undefined
            ? this.snapshot.selectedIds
            : state.selectedId === null
              ? Object.freeze([])
              : normalizeSelectedIds(
                  this.snapshot.items,
                  [state.selectedId],
                  this.snapshot.selectionMode,
                  "selection.set-state",
                );
      const anchorId =
        state.selectionAnchorId === undefined
          ? retainedAnchorId(this.snapshot.items, this.snapshot.selectionAnchorId, selectedIds)
          : validateOptionalTargetId(
              this.snapshot.items,
              state.selectionAnchorId,
              "selection.set-state",
            );
      const next = selectionSnapshot(
        this.snapshot.items,
        activeId,
        selectedIds,
        anchorId,
        this.snapshot.selectionMode,
        this.snapshot.loop,
        this.snapshot.controlled,
        this.nextRevision(),
        this.snapshot,
      );
      this.#selectionExplicit = true;
      if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
      return this.commit(next);
    } catch (cause: unknown) {
      return failure(
        invalidInput("selection.set-state", describeCause(cause), "enabled bounded selection IDs"),
      );
    }
  }

  /** Alias for hosts that call controlled replacement reconciliation explicitly. */
  reconcile(state: SelectionState): ControllerResult<SelectionSnapshot> {
    return this.setState(state);
  }

  focus(itemId: string): ControllerResult<SelectionSnapshot> {
    const active = this.active("selection.focus");
    if (!active.ok) return active;
    try {
      const index = enabledIndex(this.snapshot.items, itemId);
      if (index < 0) {
        return failure(invalidInput("selection.focus", itemId, "an enabled item ID"));
      }
      if (this.snapshot.activeId === itemId) return success(this.snapshot);
      const next = selectionSnapshot(
        this.snapshot.items,
        itemId,
        this.snapshot.selectedIds,
        this.snapshot.selectionAnchorId,
        this.snapshot.selectionMode,
        this.snapshot.loop,
        this.snapshot.controlled,
        this.nextRevision(),
        this.snapshot,
      );
      return this.commit(next);
    } catch (cause: unknown) {
      return failure(invalidInput("selection.focus", describeCause(cause), "an enabled item ID"));
    }
  }

  dispatch(input: ControllerInput): ControllerResult<SelectionDispatch> {
    const active = this.active("selection.dispatch");
    if (!active.ok) return active;
    const command = commandFor(input);
    if (!command.ok) return command;
    const previous = this.snapshot;
    switch (command.value.kind) {
      case "activate":
        return this.dispatchActivation(command.value);
      case "clear-selection":
        return this.dispatchClear(command.value);
      case "select-all":
        return this.dispatchSelectAll(command.value);
      case "select":
        return this.dispatchSelection(previous, command.value);
      case "move":
      case "first":
      case "last":
        return this.dispatchNavigation(previous, command.value);
    }
  }

  private dispatchActivation(
    command: Extract<SelectionCommand, { readonly kind: "activate" }>,
  ): ControllerResult<SelectionDispatch> {
    const target = resolveTarget(
      this.snapshot.items,
      command.target,
      this.snapshot.activeIndex,
      "selection.activate",
    );
    if (!target.ok) return target;
    return dispatchResult(
      command.commandId,
      false,
      true,
      this.snapshot,
      "activate",
      this.snapshot.items[target.value]?.id ?? this.snapshot.activeId,
    );
  }

  private dispatchClear(
    command: Extract<SelectionCommand, { readonly kind: "clear-selection" }>,
  ): ControllerResult<SelectionDispatch> {
    this.#selectionExplicit = true;
    const next = selectionSnapshot(
      this.snapshot.items,
      this.snapshot.activeId,
      [],
      null,
      this.snapshot.selectionMode,
      this.snapshot.loop,
      this.snapshot.controlled,
      this.nextRevision(),
      this.snapshot,
    );
    return this.commitSelectionResult(this.snapshot, next, command.commandId, "clear", null);
  }

  private dispatchSelectAll(
    command: Extract<SelectionCommand, { readonly kind: "select-all" }>,
  ): ControllerResult<SelectionDispatch> {
    const selectedIds =
      this.snapshot.selectionMode === "single"
        ? this.snapshot.activeId === null
          ? []
          : [this.snapshot.activeId]
        : enabledIds(this.snapshot.items);
    this.#selectionExplicit = true;
    const next = selectionSnapshot(
      this.snapshot.items,
      this.snapshot.activeId,
      selectedIds,
      selectedIds[0] ?? null,
      this.snapshot.selectionMode,
      this.snapshot.loop,
      this.snapshot.controlled,
      this.nextRevision(),
      this.snapshot,
    );
    return this.commitSelectionResult(
      this.snapshot,
      next,
      command.commandId,
      "select",
      this.snapshot.activeId,
    );
  }

  private dispatchSelection(
    previous: SelectionSnapshot,
    command: Extract<SelectionCommand, { readonly kind: "select" }>,
  ): ControllerResult<SelectionDispatch> {
    const target = resolveTarget(
      this.snapshot.items,
      command.target,
      this.snapshot.activeIndex,
      "selection.select",
    );
    if (!target.ok) return target;
    const itemId = this.snapshot.items[target.value]?.id;
    if (itemId === undefined) {
      return failure(
        invalidInput("selection.select", String(target.value), "an existing enabled item"),
      );
    }
    const selectedIds = command.extend
      ? selectionRange(this.snapshot.items, this.snapshot.selectionAnchorId, itemId)
      : command.toggle && this.snapshot.selectionMode === "multiple"
        ? toggleId(this.snapshot.selectedIds, itemId)
        : [itemId];
    const anchorId = command.extend
      ? validAnchor(this.snapshot.items, this.snapshot.selectionAnchorId)
        ? this.snapshot.selectionAnchorId
        : itemId
      : itemId;
    this.#selectionExplicit = true;
    const next = selectionSnapshot(
      this.snapshot.items,
      itemId,
      selectedIds,
      anchorId,
      this.snapshot.selectionMode,
      this.snapshot.loop,
      this.snapshot.controlled,
      this.nextRevision(),
      this.snapshot,
    );
    const eventKind: SelectionEventKind = command.extend
      ? "range"
      : command.toggle && this.snapshot.selectionMode === "multiple"
        ? "toggle"
        : "select";
    return this.commitSelectionResult(previous, next, command.commandId, eventKind, itemId);
  }

  private dispatchNavigation(
    previous: SelectionSnapshot,
    command: SelectionNavigationCommand,
  ): ControllerResult<SelectionDispatch> {
    const nextIndex = nextNavigationIndex(this.snapshot, command);
    if (!nextIndex.ok) return nextIndex;
    const nextItem = this.snapshot.items[nextIndex.value];
    if (nextItem === undefined) {
      return failure(invalidInput("selection.move", String(nextIndex.value), "an enabled item"));
    }
    let selectedIds = this.snapshot.selectedIds;
    let anchorId = this.snapshot.selectionAnchorId;
    if (command.extend && this.snapshot.selectionMode === "multiple") {
      const anchor = validAnchor(this.snapshot.items, anchorId)
        ? anchorId
        : (this.snapshot.activeId ?? nextItem.id);
      selectedIds = selectionRange(this.snapshot.items, anchor, nextItem.id);
      anchorId = anchor;
      this.#selectionExplicit = true;
    }
    const next = selectionSnapshot(
      this.snapshot.items,
      nextItem.id,
      selectedIds,
      anchorId,
      this.snapshot.selectionMode,
      this.snapshot.loop,
      this.snapshot.controlled,
      this.nextRevision(),
      this.snapshot,
    );
    return this.commitSelectionResult(
      previous,
      next,
      command.commandId,
      command.extend && this.snapshot.selectionMode === "multiple" ? "range" : "focus",
      nextItem.id,
    );
  }

  private commitSelectionResult(
    previous: SelectionSnapshot,
    next: SelectionSnapshot,
    commandId: string,
    eventKind: SelectionEventKind,
    itemId: string | null,
  ): ControllerResult<SelectionDispatch> {
    if (sameSnapshotContent(previous, next)) {
      return dispatchResult(commandId, false, false, previous, eventKind, itemId);
    }
    const committed = this.commit(next);
    if (!committed.ok) return committed;
    return dispatchResult(commandId, true, false, committed.value, eventKind, itemId);
  }

  /**
   * Publishes an unchanged selection snapshot for controllers that add
   * lifecycle state while reusing the selection state machine.
   */
  protected commitSelectionSnapshot(): ControllerResult<SelectionSnapshot> {
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
      }),
    );
  }
}

export class TabsController extends SelectionController {
  override dispatch(input: ControllerInput): ControllerResult<SelectionDispatch> {
    if (input.kind === "keyboard") {
      if (input.key === "ArrowLeft") {
        return super.dispatch({ ...input, key: "ArrowUp" });
      }
      if (input.key === "ArrowRight") {
        return super.dispatch({ ...input, key: "ArrowDown" });
      }
    }
    return super.dispatch(input);
  }
}
export class ListController extends SelectionController {}
export class MenuController extends SelectionController {}
export class TableController extends SelectionController {}
