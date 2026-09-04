import { SelectionController } from "./selection-controller.ts";
import {
  ControllerInputError,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerItem,
  type ControllerResult,
  type ControllerSnapshot,
  validateItems,
} from "./shared.ts";
import {
  commandFor,
  enabledIndex,
  nextNavigationIndex,
  retainedActiveId,
  resolveTarget,
} from "./selection-model.ts";
import { createMenuControllerClass } from "./menu-controller.ts";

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

/** Whether tab focus changes also activate the selected panel. */
export type TabsActivationMode = "automatic" | "manual";

export interface TabsControllerOptions extends SelectionControllerOptions {
  readonly activationMode?: TabsActivationMode;
}

export class TabsController extends SelectionController {
  readonly #activationMode: TabsActivationMode;
  #focusedIndex: number;
  #focusedItemId: string | null;

  constructor(options: TabsControllerOptions) {
    super(options);
    const activationMode =
      options.activationMode === undefined ? "automatic" : options.activationMode;
    if (activationMode !== "automatic" && activationMode !== "manual") {
      throw new ControllerInputError("activationMode must be automatic or manual");
    }
    this.#activationMode = activationMode;
    this.#focusedIndex = super.snapshot.activeIndex;
    this.#focusedItemId = super.snapshot.focusedId;
  }

  override get snapshot(): SelectionSnapshot {
    const snapshot = super.snapshot;
    if (snapshot.focusedId === this.#focusedItemId) return snapshot;
    return Object.freeze({ ...snapshot, focusedId: this.#focusedItemId });
  }

  get activationMode(): TabsActivationMode {
    return this.#activationMode;
  }

  /** Focus may lead selection when manual activation is enabled. */
  get focusedIndex(): number {
    if (this.#focusedItemId !== null) {
      const itemIndex = this.snapshot.items.findIndex(
        (item) => item.id === this.#focusedItemId && item.disabled !== true,
      );
      if (itemIndex >= 0) return itemIndex;
    }
    const focused = this.#focusedIndex;
    if (
      focused >= 0 &&
      focused < this.snapshot.items.length &&
      this.snapshot.items[focused]?.disabled !== true
    ) {
      return focused;
    }
    return this.snapshot.activeIndex;
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<SelectionSnapshot>> {
    if (input.kind === "keyboard" && input.key === "ArrowLeft") {
      if (this.#activationMode === "manual" && !input.modifiers?.includes("control")) {
        return this.navigate({ kind: "move", delta: -1, commandId: "selection.previous" });
      }
      return this.forward(input, "ArrowUp");
    }
    if (input.kind === "keyboard" && input.key === "ArrowRight") {
      if (this.#activationMode === "manual" && !input.modifiers?.includes("control")) {
        return this.navigate({ kind: "move", delta: 1, commandId: "selection.next" });
      }
      return this.forward(input, "ArrowDown");
    }
    if (this.#activationMode === "manual") {
      if (input.kind === "keyboard" && (input.key === "Enter" || input.key === " ")) {
        return this.activateFocused("selection.activate");
      }
      if (input.kind === "command" && input.commandId === "selection.activate") {
        return this.activateFocused(input.commandId);
      }
      const navigation = tabNavigation(input);
      if (navigation !== undefined) return this.navigate(navigation);
    }
    return this.dispatchPrepared(input);
  }

  private forward(
    input: Extract<ControllerInput, { readonly kind: "keyboard" }>,
    key: "ArrowUp" | "ArrowDown",
  ): ControllerResult<ControllerDispatch<SelectionSnapshot>> {
    return this.dispatchPrepared({ ...input, key });
  }

  override setItems(items: readonly ControllerItem[]): ControllerResult<SelectionSnapshot> {
    const previous = this.#focusedItemId;
    let normalized: readonly ControllerItem[];
    try {
      normalized = validateItems(items);
    } catch {
      return super.setItems(items);
    }
    const activeId = retainedActiveId(
      normalized,
      this.snapshot.activeId,
      this.snapshot.activeIndex,
    );
    this.#focusedItemId = retainedFocusedId(normalized, previous, activeId);
    const result = super.setItems(normalized);
    if (!result.ok) this.#focusedItemId = previous;
    return result;
  }

  override focus(itemId: string): ControllerResult<SelectionSnapshot> {
    const previous = this.#focusedItemId;
    this.#focusedItemId = itemId;
    if (this.snapshot.activeId === itemId) {
      if (this.snapshot.focusedId === itemId) return success(this.snapshot);
      const committed = this.commit(
        Object.freeze({
          ...this.snapshot,
          focusedId: itemId,
          revision: this.nextRevision(),
        }),
      );
      if (!committed.ok) this.#focusedItemId = previous;
      return committed;
    }
    const result = super.focus(itemId);
    if (!result.ok) this.#focusedItemId = previous;
    return result;
  }

  private dispatchPrepared(
    input: ControllerInput,
  ): ControllerResult<ControllerDispatch<SelectionSnapshot>> {
    const previous = this.#focusedItemId;
    const next = this.focusIdForInput(input);
    if (next !== undefined) this.#focusedItemId = next;
    const result = super.dispatch(input);
    if (!result.ok) this.#focusedItemId = previous;
    else this.syncFocus(result);
    return result;
  }

  private focusIdForInput(input: ControllerInput): string | undefined {
    const command = commandFor(input);
    if (!command.ok) return undefined;
    if (
      command.value.kind === "move" ||
      command.value.kind === "first" ||
      command.value.kind === "last"
    ) {
      const next = nextNavigationIndex(this.snapshot, command.value);
      return next.ok ? this.snapshot.items[next.value]?.id : undefined;
    }
    if (command.value.kind === "select") {
      const target = resolveTarget(
        this.snapshot.items,
        command.value.target,
        this.snapshot.activeIndex,
        "selection.select",
      );
      return target.ok ? this.snapshot.items[target.value]?.id : undefined;
    }
    return undefined;
  }

  private navigate(
    navigation: TabNavigation,
  ): ControllerResult<ControllerDispatch<SelectionSnapshot>> {
    const enabled = this.snapshot.items.flatMap((item, index) =>
      item.disabled === true ? [] : [index],
    );
    if (enabled.length === 0) {
      return failure(invalidInput("selection.move", "empty", "a non-empty enabled item list"));
    }
    const current = this.focusedIndex;
    let next: number | undefined;
    if (navigation.kind === "first") next = enabled[0];
    else if (navigation.kind === "last") next = enabled.at(-1);
    else {
      const delta: -1 | 1 = navigation.delta;
      next = nextEnabledIndex(enabled, current, delta, this.snapshot.loop);
    }
    if (next === undefined || next === current) {
      return success(
        Object.freeze({
          commandId: navigation.commandId,
          changed: false,
          activated: false,
          snapshot: this.snapshot,
        }),
      );
    }
    this.#focusedIndex = next;
    this.#focusedItemId = this.snapshot.items[next]?.id;
    const committed = this.commitSelectionSnapshot();
    if (!committed.ok) return committed;
    return success(
      Object.freeze({
        commandId: navigation.commandId,
        changed: true,
        activated: false,
        snapshot: committed.value,
      }),
    );
  }

  private activateFocused(
    commandId: string,
  ): ControllerResult<ControllerDispatch<SelectionSnapshot>> {
    const index = this.focusedIndex;
    if (index < 0) {
      return failure(invalidInput("selection.activate", "empty", "a selectable item"));
    }
    const result = super.dispatch({ kind: "command", commandId: "selection.select", index });
    this.syncFocus(result);
    if (!result.ok) return result;
    return success(Object.freeze({ ...result.value, commandId }));
  }

  private syncFocus(result: ControllerResult<ControllerDispatch<SelectionSnapshot>>): void {
    if (!result.ok) return;
    this.#focusedIndex = result.value.snapshot.activeIndex;
    this.#focusedItemId = result.value.snapshot.focusedId;
  }
}

function retainedFocusedId(
  items: readonly ControllerItem[],
  focusedId: string | null,
  fallbackId: string | null,
): string | null {
  if (focusedId !== null && enabledIndex(items, focusedId) >= 0) return focusedId;
  if (fallbackId !== null && enabledIndex(items, fallbackId) >= 0) return fallbackId;
  return items.find((item) => item.disabled !== true)?.id ?? null;
}

type TabNavigation =
  | Readonly<{ readonly kind: "move"; readonly delta: -1 | 1; readonly commandId: string }>
  | Readonly<{ readonly kind: "first"; readonly commandId: string }>
  | Readonly<{ readonly kind: "last"; readonly commandId: string }>;

function tabNavigation(input: ControllerInput): TabNavigation | undefined {
  if (input.kind === "keyboard") {
    if (input.modifiers?.includes("control")) return undefined;
    if (input.key === "ArrowUp" || input.key === "ArrowLeft" || input.key === "k") {
      return { kind: "move", delta: -1, commandId: "selection.previous" };
    }
    if (input.key === "ArrowDown" || input.key === "ArrowRight" || input.key === "j") {
      return { kind: "move", delta: 1, commandId: "selection.next" };
    }
    if (input.key === "Home") return { kind: "first", commandId: "selection.first" };
    if (input.key === "End") return { kind: "last", commandId: "selection.last" };
  }
  if (input.kind === "command") {
    if (input.commandId === "selection.previous") {
      return { kind: "move", delta: -1, commandId: input.commandId };
    }
    if (input.commandId === "selection.next") {
      return { kind: "move", delta: 1, commandId: input.commandId };
    }
    if (input.commandId === "selection.first" || input.commandId === "selection.last") {
      return {
        kind: input.commandId === "selection.first" ? "first" : "last",
        commandId: input.commandId,
      };
    }
  }
  return undefined;
}

function nextEnabledIndex(
  enabled: readonly number[],
  current: number,
  delta: -1 | 1,
  loop: boolean,
): number | undefined {
  const position = enabled.indexOf(current);
  const candidate = (position < 0 ? (delta > 0 ? -1 : enabled.length) : position) + delta;
  if (loop) return enabled[(candidate + enabled.length) % enabled.length];
  return enabled[Math.min(Math.max(candidate, 0), enabled.length - 1)];
}

export class ListController extends SelectionController {}

/** Selection state with bounded printable-key navigation for menu surfaces. */
export const MenuController = createMenuControllerClass(SelectionController);
export type { MenuControllerOptions, MenuSnapshot } from "./menu-controller.ts";

export { SelectionController };
export { TableController } from "./table.ts";
export type {
  TableCellAddress,
  TableColumnItem,
  TableControllerOptions,
  TableCursorType,
  TableDispatch,
  TableEvent,
  TableOperation,
  TableSelectOptions,
  TableSelectionAction,
  TableSelectionMode,
  TableSelectionState,
  TableSnapshot,
  TableRowItem,
  TableViewport,
  TableViewportInput,
} from "./table-types.ts";
