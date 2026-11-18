import type { KeyModifier, PointerGesture } from "../core/interaction-shared.ts";
import { success, failure } from "../runtime/result.ts";

export const MAX_CONTROLLER_ITEMS = 65_536;
export const MAX_CONTROLLER_LISTENERS = 4_096;
export const MAX_TEXT_LENGTH = 65_536;

export type ControllerErrorCode =
  | "controller-disposed"
  | "controller-invalid-input"
  | "controller-limit-exceeded"
  | "controller-listener-failed";

export interface ControllerError {
  readonly code: ControllerErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type ControllerResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ControllerError }>;

export interface ControllerItem {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  /** Optional menu-only submenu transition delays in milliseconds. */
  readonly submenuDelay?: number;
  readonly submenuCloseDelay?: number;
}

export type ControllerInput =
  | Readonly<{
      readonly kind: "keyboard";
      readonly key: string;
      readonly modifiers?: readonly KeyModifier[];
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly gesture: PointerGesture;
      /** Optional action command retained across pointer-to-controller routing. */
      readonly commandId?: string;
      readonly index?: number;
      /** Stable semantic identity for a target row. */
      readonly itemId?: string;
      readonly sourceId?: string;
      /** Stable semantic identity for a drop target. */
      readonly targetId?: string;
      readonly dropTargetId?: string;
      readonly dropId?: string;
      readonly dropPosition?: "before" | "inside" | "after";
      readonly position?: "before" | "inside" | "after";
      readonly delta?: number;
      /** Optional phase and cell coordinates for direct editor pointer input. */
      readonly phase?: "cancel" | "move" | "press" | "release" | "wheel";
      readonly column?: number;
      readonly row?: number;
      /** Optional vertical wheel delta before route normalization. */
      readonly deltaRow?: number;
      /** Optional horizontal wheel delta for two-axis controllers. */
      readonly deltaColumn?: number;
      readonly modifiers?: readonly KeyModifier[];
      readonly clickCount?: number;
      /** Stable host-assigned identity for a captured pointer contact. */
      readonly pointerId?: number;
      /** Optimistic revision used by transactional controllers. */
      readonly expectedRevision?: bigint;
      readonly revision?: bigint;
    }>
  | Readonly<{
      readonly kind: "command";
      readonly commandId: string;
      readonly index?: number;
      /** Stable semantic identity for a command target. */
      readonly itemId?: string;
      readonly sourceId?: string;
      readonly targetId?: string;
      readonly dropTargetId?: string;
      readonly dropId?: string;
      readonly dropPosition?: "before" | "inside" | "after";
      readonly position?: "before" | "inside" | "after";
      readonly amount?: number;
      readonly text?: string;
      /** Optional terminal-cell invocation coordinates for anchored surfaces. */
      readonly column?: number;
      readonly row?: number;
      readonly modifiers?: readonly KeyModifier[];
      readonly owner?: string;
      /** Optimistic revision used by transactional controllers. */
      readonly expectedRevision?: bigint;
      readonly revision?: bigint;
      /** Binds a command to the exact request/entry instance it reviewed. */
      readonly instanceToken?: string;
      /** Optional absolute UTF-16 caret offset for an IME preedit update. */
      readonly compositionCursor?: number;
      /** Optional UTF-16 selected-range start within an IME preedit. */
      readonly compositionSelectionStart?: number;
      /** Optional UTF-16 selected-range end within an IME preedit. */
      readonly compositionSelectionEnd?: number;
    }>;

export interface ControllerSnapshot {
  readonly revision: bigint;
  readonly status: "active";
}

export interface ControllerDispatch<Value extends ControllerSnapshot> {
  readonly commandId: string;
  readonly changed: boolean;
  readonly activated: boolean;
  readonly snapshot: Value;
}

export type ControllerListener<State> = (snapshot: State) => void;

export interface Controller<State extends ControllerSnapshot> {
  readonly snapshot: State;
  readonly listenerFailure: ControllerError | null;
  subscribe(listener: ControllerListener<State>): () => void;
  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<State>>;
  dispose(): ControllerResult<null>;
}

export class ControllerInputError extends Error {
  readonly code = "controller-invalid-input" as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ControllerInputError";
  }
}

export function errorRecord(
  code: ControllerErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): ControllerError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    redacted: true as const,
  });
}

export function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}:${cause.message.length}`;
  return typeof cause;
}

export function activeError(operation: string): ControllerError {
  return errorRecord(
    "controller-disposed",
    operation,
    ["an active controller"],
    ["disposed"],
    "create a new controller before dispatching input",
  );
}

export function invalidInput(
  operation: string,
  received: string,
  expected: string,
): ControllerError {
  return errorRecord(
    "controller-invalid-input",
    operation,
    [expected],
    [received],
    "send a bounded controller input matching the public contract",
  );
}

export function isFiniteInteger(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value);
}

export function validateItems(items: readonly ControllerItem[]): readonly ControllerItem[] {
  const raw: unknown = items;
  if (!Array.isArray(raw)) {
    throw new ControllerInputError("items must be an array");
  }
  if (items.length > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`at most ${MAX_CONTROLLER_ITEMS} items are supported`);
  }
  const normalized: ControllerItem[] = [];
  for (const item of items) {
    if (
      item === null ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      typeof item.label !== "string" ||
      item.id.length === 0 ||
      item.id.length > 256 ||
      item.label.length > 4096 ||
      (item.disabled !== undefined && typeof item.disabled !== "boolean") ||
      (item.selected !== undefined && typeof item.selected !== "boolean") ||
      !validOptionalDelay(item.submenuDelay) ||
      !validOptionalDelay(item.submenuCloseDelay)
    ) {
      throw new ControllerInputError("item IDs and labels must be bounded");
    }
    if (normalized.some((candidate) => candidate.id === item.id)) {
      throw new ControllerInputError(`duplicate controller item ${item.id}`);
    }
    normalized.push(Object.freeze({ ...item }));
  }
  return Object.freeze(normalized);
}

function validOptionalDelay(value: number | undefined): boolean {
  return (
    value === undefined ||
    (Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value <= 60_000)
  );
}

export abstract class ControllerBase<
  State extends ControllerSnapshot,
> implements Controller<State> {
  #snapshot: State;
  #listeners: ControllerListener<State>[] = [];
  #listenerFailure: ControllerError | null = null;
  #disposed = false;

  protected constructor(snapshot: State) {
    this.#snapshot = snapshot;
  }

  get snapshot(): State {
    return this.#snapshot;
  }

  get listenerFailure(): ControllerError | null {
    return this.#listenerFailure;
  }

  /** Whether this controller has completed deterministic listener cleanup. */
  get disposed(): boolean {
    return this.#disposed;
  }

  subscribe(listener: ControllerListener<State>): () => void {
    if (this.#disposed) return () => undefined;
    if (this.#listeners.length >= MAX_CONTROLLER_LISTENERS) {
      throw new ControllerInputError(`at most ${MAX_CONTROLLER_LISTENERS} listeners are supported`);
    }
    this.#listeners.push(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.#listeners.indexOf(listener);
      if (index >= 0) this.#listeners.splice(index, 1);
    };
  }

  dispose(): ControllerResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    this.#listeners = [];
    return success(null);
  }

  protected commit(next: State): ControllerResult<State> {
    if (this.#disposed) return failure(activeError("controller.commit"));
    this.#snapshot = next;
    const listeners = this.#listeners.slice();
    for (const listener of listeners) {
      try {
        listener(next);
      } catch (cause: unknown) {
        this.#listenerFailure ??= errorRecord(
          "controller-listener-failed",
          "controller.notify",
          ["a non-throwing subscriber"],
          [describeCause(cause)],
          "repair or remove the subscriber before dispatching again",
        );
        // A listener cannot roll back the already-published snapshot. Remove
        // it so the committed mutation remains a successful operation and the
        // same failure cannot repeat on the next dispatch.
        const index = this.#listeners.indexOf(listener);
        if (index >= 0) this.#listeners.splice(index, 1);
      }
    }
    return success(next);
  }

  protected active(operation: string): ControllerResult<true> {
    return this.#disposed ? failure(activeError(operation)) : success(true);
  }

  protected nextRevision(): bigint {
    return this.#snapshot.revision + 1n;
  }

  abstract dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<State>>;
}

export function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export function validateBoolean(value: boolean, name: string): boolean {
  if (typeof value !== "boolean") throw new ControllerInputError(`${name} must be boolean`);
  return value;
}

export function arrayIndex(property: string): number | undefined {
  const index = Number(property);
  return Number.isSafeInteger(index) &&
    index >= 0 &&
    index < 4_294_967_295 &&
    String(index) === property
    ? index
    : undefined;
}

export function validateLimit(value: number, name: string, maximum: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > maximum) {
    throw new ControllerInputError(`${name} must be between 1 and ${maximum}`);
  }
  return value;
}
