import {
  ControllerBase,
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";

export interface DialogSnapshot extends ControllerSnapshot {
  readonly kind: "dialog";
  readonly open: boolean;
  readonly invokerId: string | null;
  readonly focusableIds: readonly string[];
  readonly focusedIndex: number;
}

export type DialogDismissReason = "close" | "escape" | "outside";

export interface DialogControllerOptions {
  readonly focusableIds?: readonly string[];
  readonly open?: boolean;
  readonly invokerId?: string | null;
  /** Enable user-triggered dismissal when no narrower policy is supplied. */
  readonly dismissible?: boolean;
  readonly closeOnEscape?: boolean;
  readonly closeOnOutsideClick?: boolean;
}

export class DialogController extends ControllerBase<DialogSnapshot> {
  readonly #closeOnEscape: boolean;
  readonly #closeOnOutsideClick: boolean;

  constructor(options: DialogControllerOptions = {}) {
    if (options === null || typeof options !== "object") {
      throw new ControllerInputError("dialog options must be an object");
    }
    const focusableIds = validateIds(options.focusableIds ?? []);
    const open = validateBoolean(options.open ?? false, "open");
    const invokerId = validateInvoker(options.invokerId ?? null);
    const dismissible = validateBoolean(options.dismissible ?? true, "dismissible");
    const closeOnEscape = validateBoolean(options.closeOnEscape ?? dismissible, "closeOnEscape");
    const closeOnOutsideClick = validateBoolean(
      options.closeOnOutsideClick ?? dismissible,
      "closeOnOutsideClick",
    );
    super(
      Object.freeze({
        kind: "dialog" as const,
        revision: 0n,
        status: "active" as const,
        open,
        invokerId,
        focusableIds,
        focusedIndex: focusableIds.length > 0 ? 0 : -1,
      }),
    );
    this.#closeOnEscape = closeOnEscape;
    this.#closeOnOutsideClick = closeOnOutsideClick;
  }

  open(
    invokerId: string | null = null,
    focusableIds = this.snapshot.focusableIds,
  ): ControllerResult<DialogSnapshot> {
    if (typeof invokerId !== "string" && invokerId !== null) {
      return failure(
        invalidInput("dialog.open", typeof invokerId, "a non-empty invoker ID or null"),
      );
    }
    if (invokerId !== null && invokerId.length === 0) {
      return failure(
        invalidInput("dialog.open", "empty invoker", "a non-empty invoker ID or null"),
      );
    }
    let ids: readonly string[];
    try {
      ids = validateIds(focusableIds);
    } catch (cause: unknown) {
      return failure(invalidInput("dialog.open", describeCause(cause), "bounded unique focus IDs"));
    }
    if (
      this.snapshot.open &&
      this.snapshot.invokerId === invokerId &&
      sameIds(this.snapshot.focusableIds, ids)
    ) {
      return success(this.snapshot);
    }
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        open: true,
        invokerId,
        focusableIds: ids,
        focusedIndex: ids.length > 0 ? 0 : -1,
      }),
    );
  }

  close(): ControllerResult<DialogSnapshot> {
    const active = this.active("dialog.close");
    if (!active.ok) return active;
    if (!this.snapshot.open) return success(this.snapshot);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        open: false,
      }),
    );
  }

  setOpen(open: boolean, invokerId = this.snapshot.invokerId): ControllerResult<DialogSnapshot> {
    const active = this.active("dialog.set-open");
    if (!active.ok) return active;
    if (typeof open !== "boolean") {
      return failure(invalidInput("dialog.set-open", typeof open, "a boolean open state"));
    }
    if (open) return this.open(invokerId);
    return this.close();
  }

  /** Move focus within the dialog, wrapping at either end of the trap. */
  move(amount = 1): ControllerResult<DialogSnapshot> {
    const active = this.active("dialog.move");
    if (!active.ok) return active;
    if (!this.snapshot.open) {
      return failure(invalidInput("dialog.move", "closed dialog", "an open dialog"));
    }
    if (!Number.isSafeInteger(amount) || Math.abs(amount) > MAX_CONTROLLER_ITEMS) {
      return failure(invalidInput("dialog.move", String(amount), "a bounded integer step"));
    }
    const count = this.snapshot.focusableIds.length;
    if (count === 0 || amount === 0) return success(this.snapshot);
    const current = this.snapshot.focusedIndex < 0 ? 0 : this.snapshot.focusedIndex;
    const next = (((current + amount) % count) + count) % count;
    return this.focus(next);
  }

  focus(target: number | string): ControllerResult<DialogSnapshot> {
    const active = this.active("dialog.focus");
    if (!active.ok) return active;
    if (!this.snapshot.open) {
      return failure(invalidInput("dialog.focus", "closed dialog", "an open dialog"));
    }
    const index = dialogFocusIndex(this.snapshot.focusableIds, target);
    if (index < 0) {
      return failure(
        invalidInput("dialog.focus", String(target), "an existing focusable dialog target"),
      );
    }
    if (index === this.snapshot.focusedIndex) return success(this.snapshot);
    return this.commit(
      Object.freeze({ ...this.snapshot, revision: this.nextRevision(), focusedIndex: index }),
    );
  }

  dismiss(reason: DialogDismissReason = "close"): ControllerResult<DialogSnapshot> {
    const active = this.active("dialog.dismiss");
    if (!active.ok) return active;
    if (reason !== "close" && reason !== "escape" && reason !== "outside") {
      return failure(invalidInput("dialog.dismiss", String(reason), "close, escape, or outside"));
    }
    if (
      (reason === "escape" && !this.#closeOnEscape) ||
      (reason === "outside" && !this.#closeOnOutsideClick)
    ) {
      return success(this.snapshot);
    }
    return this.close();
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<DialogSnapshot>> {
    const active = this.active("dialog.dispatch");
    if (!active.ok) return active;
    if (input.kind === "command")
      return this.dispatchCommand(input.commandId, input.index, input.itemId);
    if (!this.snapshot.open) {
      return failure(invalidInput("dialog.dispatch", "closed dialog", "an open dialog"));
    }
    if (input.kind === "keyboard") {
      if (input.key === "Escape") return this.dispatchDismiss("dialog.close", "escape");
      if (input.key === "Tab" || input.key === "Shift+Tab") {
        const amount =
          input.key === "Shift+Tab" || input.modifiers?.includes("shift") === true ? -1 : 1;
        return this.dispatchMove("dialog.focus", amount);
      }
      return failure(invalidInput("dialog.keyboard", input.key, "Escape or Tab"));
    }
    if (input.gesture === "context") return this.dispatchDismiss("dialog.close", "outside");
    if (input.gesture === "activate") {
      const target = input.itemId ?? input.index;
      if (target === undefined) {
        return this.dispatchResult("dialog.focus", this.snapshot, false);
      }
      return this.dispatchFocusTarget("dialog.focus", target);
    }
    return failure(invalidInput("dialog.pointer", input.gesture, "activate or context"));
  }

  private dispatchCommand(
    commandId: string,
    index: number | undefined,
    itemId: string | undefined,
  ): ControllerResult<ControllerDispatch<DialogSnapshot>> {
    if (commandId === "dialog.close") return this.dispatchDismiss(commandId, "close");
    if (commandId === "dialog.cancel") return this.dispatchResult(commandId, this.snapshot, true);
    if (commandId === "dialog.focus") {
      return index === undefined && itemId === undefined
        ? this.dispatchMove(commandId, 1)
        : this.dispatchFocusTarget(commandId, itemId ?? index ?? 0);
    }
    if (commandId === "dialog.focus-next") return this.dispatchMove(commandId, 1);
    if (commandId === "dialog.focus-previous") return this.dispatchMove(commandId, -1);
    if (commandId === "dialog.focus-first") return this.dispatchFocusTarget(commandId, 0);
    if (commandId === "dialog.focus-last") {
      return this.dispatchFocusTarget(commandId, this.snapshot.focusableIds.length - 1);
    }
    if (commandId === "dialog.dismiss") return this.dispatchDismiss(commandId, "outside");
    if (!this.snapshot.open) {
      return failure(invalidInput("dialog.dispatch", "closed dialog", "an open dialog"));
    }
    return failure(invalidInput("dialog.command", commandId, "a dialog command"));
  }

  private dispatchMove(
    commandId: string,
    amount: number,
  ): ControllerResult<ControllerDispatch<DialogSnapshot>> {
    const beforeRevision = this.snapshot.revision;
    const result = this.move(amount);
    if (!result.ok) return result;
    return this.dispatchResult(commandId, result.value, false, beforeRevision);
  }

  private dispatchFocusTarget(
    commandId: string,
    target: number | string,
  ): ControllerResult<ControllerDispatch<DialogSnapshot>> {
    const beforeRevision = this.snapshot.revision;
    const result = this.focus(target);
    if (!result.ok) return result;
    return this.dispatchResult(commandId, result.value, false, beforeRevision);
  }

  private dispatchDismiss(
    commandId: string,
    reason: DialogDismissReason,
  ): ControllerResult<ControllerDispatch<DialogSnapshot>> {
    const beforeRevision = this.snapshot.revision;
    const result = this.dismiss(reason);
    if (!result.ok) return result;
    return this.dispatchResult(commandId, result.value, false, beforeRevision);
  }

  private dispatchResult(
    commandId: string,
    snapshot: DialogSnapshot,
    activated: boolean,
    beforeRevision = snapshot.revision,
  ): ControllerResult<ControllerDispatch<DialogSnapshot>> {
    return success(
      Object.freeze({
        commandId,
        changed: snapshot.revision !== beforeRevision,
        activated,
        snapshot,
      }),
    );
  }
}

function dialogFocusIndex(ids: readonly string[], target: number | string): number {
  if (typeof target === "string") return ids.indexOf(target);
  return Number.isSafeInteger(target) && target >= 0 && target < ids.length ? target : -1;
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function validateBoolean(value: boolean, name: string): boolean {
  if (typeof value !== "boolean") throw new ControllerInputError(`${name} must be boolean`);
  return value;
}

function validateInvoker(value: string | null): string | null {
  if (value !== null && (typeof value !== "string" || value.length === 0)) {
    throw new ControllerInputError("invoker ID must be non-empty or null");
  }
  return value;
}

function validateIds(ids: readonly string[]): readonly string[] {
  if (!Array.isArray(ids)) throw new ControllerInputError("focus IDs must be an array");
  if (ids.length > MAX_CONTROLLER_ITEMS) throw new ControllerInputError("too many IDs");
  const normalized: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || id.length === 0 || id.length > 256 || normalized.includes(id)) {
      throw new ControllerInputError("focus IDs must be non-empty and unique");
    }
    normalized.push(id);
  }
  return Object.freeze(normalized);
}
