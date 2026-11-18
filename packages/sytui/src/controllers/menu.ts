import {
  ControllerInputError,
  isFiniteInteger,
  invalidInput,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import {
  MenuController,
  type MenuControllerOptions,
  type MenuSnapshot,
  type SelectionSnapshot,
} from "./selection.ts";
import { success, failure } from "../runtime/result.ts";

export interface ContextMenuSnapshot extends MenuSnapshot {
  readonly open: boolean;
  /** Stable node to restore focus to after the menu is dismissed. */
  readonly invokerId: string | null;
  /** Last pointer/programmatic invocation in bounded terminal-cell coordinates. */
  readonly invocation: ContextMenuInvocation | null;
}

export interface ContextMenuControllerOptions extends MenuControllerOptions {
  readonly open?: boolean;
  readonly invokerId?: string | null;
  readonly invocation?: ContextMenuInvocation | null;
}

export interface ContextMenuInvocation {
  readonly column: number;
  readonly row: number;
}

/** Selection state with explicit open/close commands for context-menu hosts. */
export class ContextMenuController extends MenuController {
  #open: boolean;
  #invokerId: string | null;
  #invocation: ContextMenuInvocation | null;

  constructor(options: ContextMenuControllerOptions) {
    super(options);
    if (options.open !== undefined && typeof options.open !== "boolean") {
      throw new ControllerInputError("context-menu open must be boolean");
    }
    this.#open = options.open ?? false;
    this.#invokerId = validateInvoker(options.invokerId ?? null);
    this.#invocation = validateInvocation(options.invocation ?? null);
  }

  override get snapshot(): ContextMenuSnapshot {
    return Object.freeze({
      ...super.snapshot,
      open: this.#open,
      invokerId: this.#invokerId,
      invocation: this.#invocation,
    });
  }

  setOpen(
    open: boolean,
    invokerId = this.#invokerId,
    invocation: ContextMenuInvocation | null = null,
  ): ControllerResult<ContextMenuSnapshot> {
    if (typeof open !== "boolean") {
      return failure(invalidInput("context-menu.set-open", String(open), "a boolean open state"));
    }
    const validInvoker = validateInvokerResult(invokerId, "context-menu.set-open");
    if (!validInvoker.ok) return validInvoker;
    const validInvocation = validateInvocationResult(invocation, "context-menu.set-open");
    if (!validInvocation.ok) return validInvocation;
    const previousInvoker = this.#invokerId;
    const previousInvocation = this.#invocation;
    if (open) {
      this.#invokerId = validInvoker.value;
      this.#invocation = validInvocation.value;
    }
    const result = this.dispatch({
      kind: "command",
      commandId: open ? "context-menu.open" : "context-menu.close",
      ...(open && validInvoker.value !== null ? { sourceId: validInvoker.value } : {}),
      ...(open && validInvocation.value !== null
        ? { column: validInvocation.value.column, row: validInvocation.value.row }
        : {}),
    });
    if (!result.ok) {
      this.#invokerId = previousInvoker;
      this.#invocation = previousInvocation;
      return failure(result.error);
    }
    return success(result.value.snapshot);
  }

  override dispatch(
    input: ControllerInput,
  ): ControllerResult<ControllerDispatch<ContextMenuSnapshot>> {
    if (input.kind === "command") {
      switch (input.commandId) {
        case "context-menu.open":
          return this.updateOpen(true, input.commandId, input);
        case "context-menu.close":
          return this.updateOpen(false, input.commandId, input);
        case "context-menu.toggle":
          return this.updateOpen(!this.#open, input.commandId, input);
        case "context-menu.select":
        case "selection.select":
          return this.selectAndClose(input);
        default:
          break;
      }
    }
    if (input.kind === "pointer" && input.commandId === "context-menu.close") {
      return this.updateOpen(false, input.commandId, input);
    }
    if (input.kind === "pointer" && input.commandId === "context-menu.open") {
      return this.updateOpen(true, input.commandId, input);
    }
    if (input.kind === "pointer" && input.commandId === "context-menu.toggle") {
      return this.updateOpen(!this.#open, input.commandId, input);
    }
    if (input.kind === "pointer" && input.gesture === "context") {
      return this.updateOpen(true, "context-menu.open", input);
    }
    if (input.kind === "pointer" && input.index === undefined) {
      if (input.gesture === "activate") {
        return this.updateOpen(!this.#open, "context-menu.toggle", input);
      }
    }
    if (input.kind === "keyboard") {
      if (input.key === "Escape") return this.updateOpen(false, "context-menu.close");
      if (
        input.key === "ContextMenu" ||
        (input.key === "F10" && input.modifiers?.includes("shift"))
      ) {
        return this.updateOpen(true, "context-menu.open");
      }
    }
    if (input.kind === "pointer" && input.gesture === "activate") {
      return this.selectAndClose(input);
    }
    return this.mapSelection(super.dispatch(input));
  }

  private selectAndClose(
    input: Extract<ControllerInput, { readonly kind: "pointer" | "command" }>,
  ): ControllerResult<ControllerDispatch<ContextMenuSnapshot>> {
    const index = input.index;
    const commandId = input.kind === "command" ? input.commandId : undefined;
    if (index === undefined || !isFiniteInteger(index)) {
      return this.mapSelection(
        super.dispatch({ kind: "command", commandId: "selection.select", index: -1 }),
        commandId,
      );
    }
    const item = this.snapshot.items[index];
    if (item === undefined || item.disabled === true) {
      return this.mapSelection(
        super.dispatch({ kind: "command", commandId: "selection.select", index }),
        commandId,
      );
    }
    const wasOpen = this.#open;
    this.#open = false;
    const result = super.dispatch({ kind: "command", commandId: "selection.select", index });
    if (!result.ok) this.#open = wasOpen;
    return this.mapSelection(result, commandId);
  }

  private updateOpen(
    open: boolean,
    commandId: string,
    input?: ControllerInput,
  ): ControllerResult<ControllerDispatch<ContextMenuSnapshot>> {
    const active = this.active(`context-menu.${open ? "open" : "close"}`);
    if (!active.ok) return failure(active.error);
    const nextInvokerId = open ? invocationInvoker(input, this.#invokerId) : this.#invokerId;
    const nextInvocation = open ? invocationPoint(input, this.#invocation) : this.#invocation;
    if (
      open === this.#open &&
      nextInvokerId === this.#invokerId &&
      sameInvocation(nextInvocation, this.#invocation)
    ) {
      return success(
        Object.freeze({
          commandId,
          changed: false,
          activated: false,
          snapshot: this.snapshot,
        }),
      );
    }
    const previousOpen = this.#open;
    const previousInvokerId = this.#invokerId;
    const previousInvocation = this.#invocation;
    this.#open = open;
    this.#invokerId = nextInvokerId;
    this.#invocation = nextInvocation;
    const previousRevision = this.snapshot.revision;
    const committed = this.commitSelectionSnapshot();
    if (!committed.ok) {
      this.#open = previousOpen;
      this.#invokerId = previousInvokerId;
      this.#invocation = previousInvocation;
      return failure(committed.error);
    }
    return success(
      Object.freeze({
        commandId,
        changed: committed.value.revision !== previousRevision,
        activated: false,
        snapshot: this.snapshot,
      }),
    );
  }

  private mapSelection(
    result: ControllerResult<ControllerDispatch<SelectionSnapshot>>,
    commandId?: string,
  ): ControllerResult<ControllerDispatch<ContextMenuSnapshot>> {
    if (!result.ok) return failure(result.error);
    return success(
      Object.freeze({
        ...result.value,
        ...(commandId === undefined ? {} : { commandId }),
        snapshot: this.snapshot,
      }),
    );
  }
}

function validateInvoker(value: string | null): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    throw new ControllerInputError("context-menu invokerId must be a bounded non-empty ID");
  }
  return value;
}

function validateInvocation(value: ContextMenuInvocation | null): ContextMenuInvocation | null {
  if (value === null) return null;
  if (
    typeof value !== "object" ||
    !isCellCoordinate(value.column) ||
    !isCellCoordinate(value.row)
  ) {
    throw new ControllerInputError("context-menu invocation must use bounded cell coordinates");
  }
  return Object.freeze({ column: value.column, row: value.row });
}

function validateInvokerResult(
  value: string | null,
  operation: string,
): ControllerResult<string | null> {
  try {
    return success(validateInvoker(value));
  } catch (cause: unknown) {
    return failure(
      invalidInput(
        operation,
        cause instanceof Error ? cause.message : "invalid",
        "a bounded non-empty invoker ID or null",
      ),
    );
  }
}

function validateInvocationResult(
  value: ContextMenuInvocation | null,
  operation: string,
): ControllerResult<ContextMenuInvocation | null> {
  try {
    return success(validateInvocation(value));
  } catch (cause: unknown) {
    return failure(
      invalidInput(
        operation,
        cause instanceof Error ? cause.message : "invalid",
        "bounded terminal-cell coordinates or null",
      ),
    );
  }
}

function invocationInvoker(
  input: ControllerInput | undefined,
  fallback: string | null,
): string | null {
  const candidate =
    input?.kind === "command" || input?.kind === "pointer" ? input.sourceId : undefined;
  if (candidate === undefined) return fallback;
  return isBoundedInvoker(candidate) ? candidate : fallback;
}

function invocationPoint(
  input: ControllerInput | undefined,
  fallback: ContextMenuInvocation | null,
): ContextMenuInvocation | null {
  if (input?.kind === "keyboard") return null;
  if (input?.kind === "command" && input.column === undefined && input.row === undefined) {
    return null;
  }
  const column = input?.kind === "command" || input?.kind === "pointer" ? input.column : undefined;
  const row = input?.kind === "command" || input?.kind === "pointer" ? input.row : undefined;
  if (input === undefined || (column === undefined && row === undefined)) return fallback;
  if (!isCellCoordinate(column) || !isCellCoordinate(row)) return null;
  return Object.freeze({ column, row });
}

function isCellCoordinate(value: number | undefined): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647
  );
}

function isBoundedInvoker(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function sameInvocation(
  left: ContextMenuInvocation | null,
  right: ContextMenuInvocation | null,
): boolean {
  return (
    left === right ||
    (left !== null && right !== null && left.column === right.column && left.row === right.row)
  );
}
