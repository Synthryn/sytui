import { startTimer, type Timer } from "../runtime/timers.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { NativeDispatchAuthorityError } from "./interaction-native-dispatch.ts";
import type {
  InputEvent,
  InputFocusEvent,
  InputResizeEvent,
  InputKeyEvent,
  InputTextEvent,
  InputMouseEvent,
  InputErrorEvent,
  InputPasteEvent,
  InputSignalEvent,
} from "./input-types.ts";
import type {
  CompositeKeyInspection,
  CompositeKeyRouterOptions,
} from "../core/interaction-composite.ts";
import type { KeyboardOutcome } from "../core/interaction-keyboard.ts";
import type { PointerOutcome, HitTester } from "../core/interaction-pointer.ts";
import type { CommandRegistry } from "../core/interaction-commands.ts";
import type { EventDispatcher } from "../core/interaction-events.ts";
import type { FocusManager } from "../core/interaction-focus.ts";
import type {
  CommandContext,
  CommandInvocation,
  InteractionError,
  InteractionResult,
} from "../core/interaction-shared.ts";
import { success, failure } from "../runtime/result.ts";

const HANDLER_CAUSES = new WeakMap<InteractionError, unknown>();

interface InteractionOperationOwner {
  readonly owner: object;
  readonly parent: InteractionOperationOwner | undefined;
  active: boolean;
}
const OPERATION_OWNERS = new AsyncLocalStorage<InteractionOperationOwner>();

interface InteractionActualWork {
  readonly pending: Set<Promise<void>>;
  readonly failures: Map<unknown, unknown>;
  failureReport: Error | null;
  /** Resolves once running work is no longer waited for. */
  readonly abandoned: PromiseWithResolvers<void>;
  isAbandoned: boolean;
}
const ACTUAL_WORK = new WeakMap<object, InteractionActualWork>();

function actualWorkFor(owner: object): InteractionActualWork {
  let work = ACTUAL_WORK.get(owner);
  if (work === undefined) {
    work = {
      pending: new Set(),
      failures: new Map(),
      failureReport: null,
      abandoned: Promise.withResolvers<void>(),
      isAbandoned: false,
    };
    ACTUAL_WORK.set(owner, work);
  }
  return work;
}

export function trackInteractionWork(owner: object, operation: Promise<unknown>): void {
  const work = actualWorkFor(owner);
  const settled = operation.then(
    () => undefined,
    () => undefined,
  );
  work.pending.add(settled);
  void settled.then(() => work.pending.delete(settled));
}

export function retainInteractionWorkFailure(
  owner: object,
  cause: unknown,
  receipt: unknown = cause,
): void {
  const work = actualWorkFor(owner);
  if (!work.failures.has(receipt)) {
    work.failures.set(receipt, cause);
    work.failureReport = null;
  }
}

export function acknowledgeInteractionWorkFailure(owner: object, receipt: object): void {
  const work = actualWorkFor(owner);
  if (work.failures.delete(receipt)) work.failureReport = null;
}

export async function joinInteractionWork(owner: object): Promise<void> {
  const work = actualWorkFor(owner);
  // A reentrant close can arrive before the current callback returns its promise.
  await Promise.resolve();
  await Promise.race([settlePending(work), work.abandoned.promise]);
  if (work.failures.size > 0) {
    const [first] = work.failures.values();
    work.failureReport ??=
      work.failures.size === 1 && first instanceof Error
        ? first
        : new AggregateError([...work.failures.values()], "asynchronous interaction work failed");
    throw work.failureReport;
  }
}

async function settlePending(work: InteractionActualWork): Promise<void> {
  while (work.pending.size > 0 && !work.isAbandoned) await Promise.all(work.pending);
}

/**
 * Stop waiting for the owner's running work, now and in joins already waiting. The work keeps
 * running and its failures are still kept.
 */
export function abandonInteractionWork(owner: object): void {
  const work = actualWorkFor(owner);
  work.isAbandoned = true;
  work.abandoned.resolve();
}

export class ReentrantQueueWaitError extends Error {
  readonly code = "SYTUI_REENTRANT_QUEUE_WAIT";
  constructor(operation: string) {
    super(
      `Cannot ${operation} from a callback that owns the awaited queue; return from the callback before awaiting that work`,
    );
    this.name = "ReentrantQueueWaitError";
  }
}

export function isInteractionOperationOwner(owner: object): boolean {
  let context = OPERATION_OWNERS.getStore();
  while (context !== undefined) {
    if (!context.active) return false;
    if (context.owner === owner) return true;
    context = context.parent;
  }
  return false;
}

export function assertInteractionQueueWait(owner: object, operation: string): void {
  if (isInteractionOperationOwner(owner)) throw new ReentrantQueueWaitError(operation);
}

export function createInteractionFinalization(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  return Promise.withResolvers<void>();
}

export function requestInteractionClose<Value>(
  owner: object | null,
  close: () => Promise<Value>,
): Promise<Value> {
  const guardedOwner = owner ?? OPERATION_OWNERS.getStore()?.owner;
  const operation = OPERATION_OWNERS.exit(close);
  if (guardedOwner === undefined || !isInteractionOperationOwner(guardedOwner)) return operation;
  return new InteractionClosePromise(operation, guardedOwner);
}

// Observe waits, not requests: a Quit callback may request its own teardown.
class InteractionClosePromise<Value> extends Promise<Value> {
  readonly #owner: object;

  constructor(operation: Promise<Value>, owner: object) {
    super((resolve, reject) => {
      void operation.then(resolve, reject);
    });
    this.#owner = owner;
  }

  static override get [Symbol.species](): PromiseConstructor {
    return Promise;
  }

  override then<Fulfilled = Value, Rejected = never>(
    fulfilled?: ((value: Value) => Fulfilled | PromiseLike<Fulfilled>) | null,
    rejected?: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null,
  ): Promise<Fulfilled | Rejected> {
    if (isInteractionOperationOwner(this.#owner)) {
      // Reject the self-wait, but still observe the teardown that the request started.
      void super.then(undefined, () => undefined);
      return Promise.reject<Value>(new ReentrantQueueWaitError("close")).then(fulfilled, rejected);
    }
    return super.then(fulfilled, rejected);
  }
}

const CALLBACK_SIGNALS = new WeakMap<InputInteractionLifecycle, AbortSignal>();

export function bindInteractionCallbackSignal(
  lifecycle: InputInteractionLifecycle,
  signal: AbortSignal,
): void {
  const bound = CALLBACK_SIGNALS.get(lifecycle);
  if (bound !== undefined && bound !== signal)
    throw new Error("interaction callback lifecycle already bound");
  CALLBACK_SIGNALS.set(lifecycle, signal);
}

export function interactionCallbackSignal(lifecycle: InputInteractionLifecycle): AbortSignal {
  return CALLBACK_SIGNALS.get(lifecycle) ?? lifecycle.signal;
}

function isAsyncOperation(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function runOwnedInteractionCallback<Value>(
  owner: object,
  operation: () => Value | Promise<Value>,
): Value | Promise<Value> {
  const context = { owner, active: true, parent: OPERATION_OWNERS.getStore() };
  try {
    const result = OPERATION_OWNERS.run(context, operation);
    if (isAsyncOperation(result))
      return Promise.resolve(result).finally(() => {
        context.active = false;
      });
    context.active = false;
    return result;
  } catch (cause: unknown) {
    context.active = false;
    throw cause;
  }
}

export function runInteractionOperation<Value>(
  owner: object,
  operation: () => Value | Promise<Value>,
): Promise<Value> {
  let actual: Promise<Value>;
  try {
    actual = Promise.resolve(runOwnedInteractionCallback(owner, operation));
  } catch (cause: unknown) {
    actual = Promise.reject(cause);
  }
  trackInteractionWork(owner, actual);
  return actual;
}

export function runSynchronousInteractionCallback(owner: object, operation: () => void): void {
  void runOwnedInteractionCallback(owner, operation);
}

function callbackOwnerClosed(): NativeDispatchAuthorityError {
  return new NativeDispatchAuthorityError(
    handlerError("callback", new Error("callback owner closed")),
  );
}

interface CoalescedCallbackFailure {
  readonly receipt: object;
  readonly park: (cause: unknown) => void;
}

function reportCoalescedFailure(
  owner: object,
  coalesced: CoalescedCallbackFailure | undefined,
  cause: unknown,
): void {
  if (coalesced === undefined) return;
  retainInteractionWorkFailure(owner, cause, coalesced.receipt);
  coalesced.park(cause);
}

export function runInputCallback<Value>(
  operation: () => Value | Promise<Value>,
  lifecycle: InputInteractionLifecycle | undefined,
  coalesced?: CoalescedCallbackFailure,
): Value | Promise<Value> {
  if (lifecycle === undefined) {
    try {
      const value = operation();
      if (isAsyncOperation(value))
        return Promise.resolve(value).catch((cause: unknown) => {
          coalesced?.park(cause);
          throw cause;
        });
      return value;
    } catch (cause: unknown) {
      coalesced?.park(cause);
      throw cause;
    }
  }
  const signal = interactionCallbackSignal(lifecycle);
  let abandoned = false;
  let releaseFailed = false;
  const returned = runOwnedInteractionCallback(signal, () => {
    let release: () => void;
    try {
      release = lifecycle.beginCallback();
    } catch (cause: unknown) {
      if (!(cause instanceof NativeDispatchAuthorityError))
        reportCoalescedFailure(signal, coalesced, cause);
      throw cause;
    }
    let entered = false;
    const finish = (result: { ok: true; value: Value } | { ok: false; cause: unknown }): Value => {
      try {
        release();
      } catch (cleanup: unknown) {
        releaseFailed = true;
        retainInteractionWorkFailure(signal, cleanup);
        if (!result.ok && entered) retainInteractionWorkFailure(signal, result.cause);
        const cleanupFailure = new AggregateError(
          result.ok ? [cleanup] : [result.cause, cleanup],
          "input callback release failed",
          { cause: cleanup },
        );
        coalesced?.park(cleanupFailure);
        throw cleanupFailure;
      }
      if (!result.ok) {
        if (entered) reportCoalescedFailure(signal, coalesced, result.cause);
        throw result.cause;
      }
      return result.value;
    };
    let result: Value | Promise<Value>;
    try {
      if (signal.aborted) throw callbackOwnerClosed();
      entered = true;
      result = operation();
      if (isAsyncOperation(result))
        return Promise.resolve(result).then(
          (value) => finish({ ok: true, value }),
          (cause: unknown) => finish({ ok: false, cause }),
        );
    } catch (cause: unknown) {
      return finish({ ok: false, cause });
    }
    return finish({ ok: true, value: result });
  });
  if (!isAsyncOperation(returned)) return returned;
  const actual = Promise.resolve(returned).catch((cause: unknown) => {
    if (coalesced === undefined && abandoned && !releaseFailed)
      retainInteractionWorkFailure(signal, cause);
    throw cause;
  });
  trackInteractionWork(signal, actual);
  return rejectInteractionOnAbort(actual, signal, () => {
    abandoned = true;
    return callbackOwnerClosed();
  });
}

/** Lifecycle context supplied to asynchronous interaction callbacks. */
export interface InputInteractionCallbackContext {
  readonly signal: AbortSignal;
}

/** Host-owned lifecycle bridge used to track callbacks during teardown. */
export interface InputInteractionLifecycle {
  readonly signal: AbortSignal;
  readonly beginCallback: () => () => void;
  /** Join callbacks according to the embedding lifecycle's cancellation contract. */
  readonly joinCallbacks?: () => Promise<void>;
  /** Stop `joinCallbacks` from waiting for callbacks that are still running. */
  readonly abandonCallbacks?: () => void;
}

type InputInteractionAsyncHandler<Event, Result = boolean | void> = (
  event: Event,
  context?: InputInteractionCallbackContext,
) => Result | Promise<Result>;

/**
 * Stop awaiting an application callback when its owning lifecycle closes.
 * The callback remains application-owned, so its promise is deliberately not
 * cancelled; attaching both settlement handlers keeps a later rejection from
 * becoming unhandled while the host reports the lifecycle cancellation.
 */
export function rejectInteractionOnAbort<Value>(
  operation: Promise<Value>,
  signal: AbortSignal,
  onAbort: () => unknown,
): Promise<Value> {
  return new Promise<Value>((resolve, reject) => {
    let settled = false;
    let cancellationTimer: Timer | undefined;

    const cleanup = (): void => {
      signal.removeEventListener("abort", abort);
      cancellationTimer?.cancel();
    };
    const settle = (
      result: Readonly<
        | { readonly kind: "resolve"; readonly value: Value }
        | { readonly kind: "reject"; readonly value: unknown }
      >,
    ): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (result.kind === "resolve") resolve(result.value);
      else reject(result.value);
    };
    const abort = (): void => {
      signal.removeEventListener("abort", abort);
      cancellationTimer = startTimer(() => {
        try {
          settle({ kind: "reject", value: onAbort() });
        } catch (cause: unknown) {
          settle({ kind: "reject", value: cause });
        }
      }, 0);
    };

    void operation.then(
      (value) => settle({ kind: "resolve", value }),
      (cause: unknown) => settle({ kind: "reject", value: cause }),
    );
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

type HandlerResult = boolean | void;
type InputHandlerOperation =
  | "composition"
  | "error"
  | "focus"
  | "key"
  | "mouse"
  | "paste"
  | "signal"
  | "text";
type SyncInputHandler<Event> = (event: Event) => HandlerResult;
type AsyncInputHandler<Event> = (
  event: Event,
  context?: InputInteractionCallbackContext,
) => HandlerResult | Promise<HandlerResult>;
type SyncCommandHandler = (invocation: CommandInvocation) => undefined;
type AsyncCommandHandler = (
  invocation: CommandInvocation,
  context?: InputInteractionCallbackContext,
) => void | Promise<void>;

export function invokeInputSync<Event>(
  operation: InputHandlerOperation,
  handler: SyncInputHandler<Event> | undefined,
  event: Event,
  asyncHandlerConfigured = false,
): InteractionResult<boolean> {
  if (handler === undefined) {
    return asyncHandlerConfigured ? failure(asyncHandlerError(operation)) : success(false);
  }
  try {
    return success(handler(event) !== false);
  } catch (cause: unknown) {
    return failure(handlerError(operation, cause));
  }
}

export async function invokeInputAsync<Event>(
  operation: InputHandlerOperation,
  handler: AsyncInputHandler<Event> | undefined,
  event: Event,
  lifecycle?: InputInteractionLifecycle,
): Promise<InteractionResult<boolean>> {
  if (handler === undefined) return success(false);
  if (lifecycle !== undefined && interactionCallbackSignal(lifecycle).aborted)
    return success(false);
  try {
    const result = await runInputCallback(
      () => handler(event, lifecycle === undefined ? undefined : { signal: lifecycle.signal }),
      lifecycle,
    );
    return success(result !== false);
  } catch (cause: unknown) {
    return failure(handlerError(operation, cause));
  }
}

export function invokeCommandSync(
  handler: SyncCommandHandler | undefined,
  invocation: CommandInvocation,
  asyncHandlerConfigured = false,
): InteractionResult<null> {
  if (handler === undefined) {
    return asyncHandlerConfigured ? failure(asyncHandlerError("command")) : success(null);
  }
  try {
    handler(invocation);
    return success(null);
  } catch (cause: unknown) {
    return failure(handlerError("command", cause));
  }
}

export async function invokeCommandAsync(
  handler: AsyncCommandHandler | undefined,
  invocation: CommandInvocation,
  lifecycle?: InputInteractionLifecycle,
): Promise<InteractionResult<null>> {
  if (handler === undefined) return success(null);
  if (lifecycle !== undefined && interactionCallbackSignal(lifecycle).aborted) return success(null);
  try {
    await runInputCallback(
      () => handler(invocation, lifecycle === undefined ? undefined : { signal: lifecycle.signal }),
      lifecycle,
    );
    return success(null);
  } catch (cause: unknown) {
    return failure(handlerError("command", cause));
  }
}

export function handlerError(operation: string, cause: unknown): InteractionError {
  if (cause instanceof NativeDispatchAuthorityError) return cause.error;
  const received =
    cause instanceof Error ? "handler threw an Error" : "handler threw an unknown value";
  const error = Object.freeze({
    code: "interaction-event-failed" as const,
    operation: `interaction.input.${operation}`,
    expected: Object.freeze([`a non-throwing ${operation} input handler`]),
    received: Object.freeze([received]),
    remedy: `repair the ${operation} input handler before dispatching input again`,
    severity: "error" as const,
    redacted: true as const,
  });
  HANDLER_CAUSES.set(error, cause);
  return error;
}

/** Records the throwable behind an interaction error so the app failure it becomes carries it. */
export function withInteractionCause(error: InteractionError, cause: unknown): InteractionError {
  HANDLER_CAUSES.set(error, cause);
  return error;
}

/** The handler's own error when it threw one; otherwise an error that keeps the interaction code. */
export function interactionFailureOf(error: InteractionError): Error {
  const cause = HANDLER_CAUSES.get(error);
  if (cause instanceof Error) return cause;
  return Object.assign(new Error(error.remedy, { cause }), { code: error.code });
}

export function getInteractionHandlerCause(error: InteractionError): unknown {
  return HANDLER_CAUSES.get(error);
}

function asyncHandlerError(operation: string): InteractionError {
  return Object.freeze({
    code: "interaction-event-failed" as const,
    operation: `interaction.input.${operation}`,
    expected: Object.freeze([`a synchronous ${operation} input handler`]),
    received: Object.freeze([`an asynchronous ${operation} handler is configured`]),
    remedy: `dispatch the event with dispatchAsync or configure a synchronous ${operation} handler`,
    severity: "error" as const,
    redacted: true as const,
  });
}

export type InputInteractionHandlerResult = boolean | void;

export type InputInteractionKeyHandler = (event: InputKeyEvent) => InputInteractionHandlerResult;

export type InputInteractionAsyncKeyHandler = InputInteractionAsyncHandler<InputKeyEvent>;

export type InputInteractionTextHandler = (event: InputTextEvent) => InputInteractionHandlerResult;

export type InputInteractionAsyncTextHandler = InputInteractionAsyncHandler<InputTextEvent>;

export type InputInteractionCompositionHandler = (
  event: InputTextEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncCompositionHandler = InputInteractionAsyncHandler<InputTextEvent>;

export type InputInteractionSignalHandler = (event: InputSignalEvent) => void;
export type InputInteractionAsyncSignalHandler = InputInteractionAsyncHandler<
  InputSignalEvent,
  void
>;

export type InputInteractionMouseHandler = (
  event: InputMouseEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncMouseHandler = InputInteractionAsyncHandler<InputMouseEvent>;

export type InputInteractionPasteHandler = (
  event: InputPasteEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncPasteHandler = InputInteractionAsyncHandler<InputPasteEvent>;

export interface InputInteractionHostOptions {
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly onCommand?: (invocation: CommandInvocation) => undefined;
  readonly onCommandAsync?: (
    invocation: CommandInvocation,
    context?: InputInteractionCallbackContext,
  ) => void | Promise<void>;
  readonly onKey?: InputInteractionKeyHandler;
  readonly onKeyAsync?: InputInteractionAsyncKeyHandler;
  /** Fallback mouse handler used when no semantic pointer command matches. */
  readonly onMouse?: InputInteractionMouseHandler;
  readonly onMouseAsync?: InputInteractionAsyncMouseHandler;
  /** Renderer-owned continuation for an active primary-pointer selection. */
  readonly onPointerContinuation?: InputInteractionMouseHandler;
  readonly onPaste?: InputInteractionPasteHandler;
  readonly onPasteAsync?: InputInteractionAsyncPasteHandler;
  /** Told of input the parser refused, such as a paste over its byte limit. */
  readonly onInputError?: (event: InputErrorEvent) => void;
  readonly onResize?: (event: InputResizeEvent) => void;
  readonly onComposition?: InputInteractionCompositionHandler;
  readonly onCompositionAsync?: InputInteractionAsyncCompositionHandler;
  readonly onFocus?: (event: InputFocusEvent) => void;
  readonly onFocusAsync?: (
    event: InputFocusEvent,
    context?: InputInteractionCallbackContext,
  ) => void | Promise<void>;
  readonly onSignal?: (event: InputSignalEvent) => void;
  readonly onSignalAsync?: InputInteractionAsyncSignalHandler;
  readonly onText?: InputInteractionTextHandler;
  readonly onTextAsync?: InputInteractionAsyncTextHandler;
  /** Called when retained element metadata reports a state change. */
  readonly onLifecycleInvalidate?: () => void;
  /** Optional lifecycle bridge for callback cancellation and teardown joins. */
  readonly lifecycle?: InputInteractionLifecycle;
  readonly compositeKeyRouterOptions?: Pick<CompositeKeyRouterOptions, "now" | "timeoutMs">;
  /**
   * The application's preferred focus target, read at each publication. It
   * replaces the first-target fallback when focus must move; valid focus, modal
   * restoration, pointer presses and roving replacement keep precedence.
   */
  readonly defaultFocusTarget?: () => bigint | null;
  /**
   * Adjusts the context keyboard commands are looked up in. The published one lags the app's own
   * focus and modals by the commits it has not published yet; a key typed after such a commit is
   * for the state the app has.
   */
  readonly keyboardContext?: (published: CommandContext) => CommandContext;
}

export type InputInteractionRoute =
  | "focus"
  | "error"
  | "ignored"
  | "keyboard"
  | "paste"
  | "pointer"
  | "resize"
  | "text";
export interface InputInteractionViewport {
  readonly columns: number;
  readonly rows: number;
}
export interface InputInteractionHostSnapshot {
  /** The focus manager's committed target after the latest dispatched input. */
  readonly focusedNodeId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
  /** Bounded prefix progress and overlap metadata for keyboard help surfaces. */
  readonly compositeKey?: CompositeKeyInspection | null;
}

export interface InputInteractionReceipt {
  readonly command: CommandInvocation | null;
  readonly event: InputEvent;
  readonly handled: boolean;
  readonly keyboard: KeyboardOutcome | null;
  readonly pointer: PointerOutcome | null;
  readonly route: InputInteractionRoute;
  readonly targetId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
}

export type InputInteractionCommandHandler = (invocation: CommandInvocation) => undefined;

export type InputInteractionAsyncCommandHandler = (
  invocation: CommandInvocation,
  context?: InputInteractionCallbackContext,
) => void | Promise<void>;
