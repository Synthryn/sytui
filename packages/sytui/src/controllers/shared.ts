import type { KeyModifier, PointerGesture } from "../core/interaction-shared.ts";
import { success, failure } from "../runtime/result.ts";

/** Two presses this close in time are one double click, as desktops default to. */
export const MULTI_CLICK_MS = 500;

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
      readonly itemId?: string;
      readonly sourceId?: string;
      readonly targetId?: string;
      readonly dropTargetId?: string;
      readonly dropId?: string;
      readonly dropPosition?: "before" | "inside" | "after";
      readonly position?: "before" | "inside" | "after";
      readonly delta?: number;
      readonly phase?: "cancel" | "move" | "press" | "release" | "wheel";
      readonly column?: number;
      readonly row?: number;
      readonly deltaRow?: number;
      readonly deltaColumn?: number;
      readonly modifiers?: readonly KeyModifier[];
      readonly clickCount?: number;
      /** UTF-16 offset the host read from the drawn text; `column` and `row` then only say where the pointer was. */
      readonly offset?: number;
      /** `trailing`: the pointer was over the second half of the character that ends at `offset`. */
      readonly affinity?: "leading" | "trailing";
      readonly pointerId?: number;
      readonly expectedRevision?: bigint;
      readonly revision?: bigint;
    }>
  | Readonly<{
      readonly kind: "command";
      readonly commandId: string;
      readonly index?: number;
      readonly itemId?: string;
      readonly sourceId?: string;
      readonly targetId?: string;
      readonly dropTargetId?: string;
      readonly dropId?: string;
      readonly dropPosition?: "before" | "inside" | "after";
      readonly position?: "before" | "inside" | "after";
      readonly amount?: number;
      readonly text?: string;
      readonly column?: number;
      readonly row?: number;
      readonly modifiers?: readonly KeyModifier[];
      readonly owner?: string;
      readonly expectedRevision?: bigint;
      readonly revision?: bigint;
      /** Binds a command to the exact request/entry instance it reviewed. */
      readonly instanceToken?: string;
      /** IME preedit offsets in UTF-16 units; the caret offset is absolute. */
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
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

function activeError(operation: string): ControllerError {
  return errorRecord(
    "controller-disposed",
    operation,
    ["an active controller"],
    ["disposed"],
    "create a new controller before dispatching input",
  );
}

// Input bindings drop these rejections silently. Custom controllers report them too, so they are
// recognised by value rather than by identity.
export const TEXT_LIMIT_EXPECTED = "text within maxLength";
export const COMPOSITION_LIMIT_PREFIX = "well-formed text no longer than ";
/** The longest pre-edit an input method may hand over, in UTF-16 units. */
export const MAX_COMPOSITION_TEXT_LENGTH = 16_384;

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

export abstract class ControllerBase<State extends ControllerSnapshot> {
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
        // The snapshot is already published, so drop the listener rather than fail the commit
        // and repeat the same failure on every dispatch.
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
