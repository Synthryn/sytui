import type { InteractionError, InteractionResult } from "@sytui/core";
import type { InputInteractionLifecycle } from "./interaction-handlers.ts";
import type { InputParserEvent } from "./input-parser-types.ts";

// Native authority can change while another interaction owns the async queue.
const guards = new WeakMap<object, () => InteractionResult<boolean>>();
const preparations = new WeakMap<object, NativeDispatchPreparation>();

export interface NativeDispatchPreparationContext {
  readonly focusNode: (nodeId: bigint | null) => InteractionResult<bigint | null>;
}

export type NativeDispatchPreparation = (
  context: NativeDispatchPreparationContext,
) => InteractionResult<unknown>;

export interface NativeDispatchScope {
  readonly validate: () => InteractionResult<boolean>;
  readonly failure: () => InteractionError | null;
  readonly lifecycle: InputInteractionLifecycle;
  readonly prepare: NativeDispatchPreparation | undefined;
}

export class NativeDispatchAuthorityError extends Error {
  readonly error: InteractionError;

  constructor(error: InteractionError) {
    super(error.remedy);
    this.error = error;
  }
}

function assertAuthority(validate: () => InteractionResult<boolean>): void {
  const result = validate();
  if (!result.ok) throw new NativeDispatchAuthorityError(result.error);
}

export function createNativeDispatchScope(
  lifecycle: InputInteractionLifecycle,
  validate: (() => InteractionResult<boolean>) | undefined,
  prepare?: NativeDispatchPreparation,
): NativeDispatchScope | undefined {
  if (validate === undefined) return undefined;
  let failure: InteractionError | null = null;
  const check = (): InteractionResult<boolean> => {
    const result = validate();
    if (!result.ok) failure ??= result.error;
    return result;
  };
  return Object.freeze({
    validate: check,
    failure: () => failure,
    prepare,
    lifecycle: Object.freeze({
      signal: lifecycle.signal,
      beginCallback: () => {
        assertAuthority(check);
        const release = lifecycle.beginCallback();
        try {
          assertAuthority(check);
          return release;
        } catch (cause: unknown) {
          release();
          throw cause;
        }
      },
    }),
  });
}

export function attachNativeDispatchGuard(
  event: InputParserEvent,
  guard: () => InteractionResult<boolean>,
  prepare?: NativeDispatchPreparation,
): void {
  guards.set(event, guard);
  if (prepare === undefined) preparations.delete(event);
  else preparations.set(event, prepare);
}

export function nativeDispatchGuard(
  event: InputParserEvent,
): (() => InteractionResult<boolean>) | undefined {
  return guards.get(event);
}

export function nativeDispatchPreparation(
  event: InputParserEvent,
): NativeDispatchPreparation | undefined {
  return preparations.get(event);
}
