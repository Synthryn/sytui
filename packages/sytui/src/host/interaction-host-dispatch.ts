import {
  NativeDispatchAuthorityError,
  type NativeDispatchScope,
} from "./interaction-native-dispatch.ts";
import { type CommandInvocation, type InteractionResult } from "../core/interaction-shared.ts";
import { type FocusManager } from "../core/interaction-focus.ts";
import { type KeyboardOutcome } from "../core/interaction-keyboard.ts";
import { type PointerOutcome, type PointerRouter } from "../core/interaction-pointer.ts";
import type {
  InputFocusEvent,
  InputInteractionReceipt,
  InputInteractionRoute,
  InputKeyEvent,
  InputMouseEvent,
  InputEvent,
  InputErrorEvent,
} from "./index.ts";
import type {
  InputInteractionAsyncPasteHandler,
  InputInteractionAsyncMouseHandler,
  InputInteractionMouseHandler,
  InputInteractionHostOptions,
  InputInteractionPasteHandler,
} from "./interaction-host.ts";
import { invokeInputSync, type InputInteractionLifecycle } from "./interaction-handlers.ts";
import {
  ASYNC_INTERACTION_ABORTED,
  dispatchInteractionFocus,
  dispatchInteractionResize,
  dispatchInteractionResizeAsync,
  dispatchInteractionSignal,
  dispatchInteractionSignalAsync,
  dispatchInteractionText,
  dispatchInteractionTextAsync,
  type LifecycleContext,
} from "./interaction-lifecycle.ts";
import { dispatchHostPaste, dispatchHostPasteAsync } from "./interaction-host-paste.ts";
import type { InputInteractionHostOperations } from "./interaction-host-operations.ts";
import {
  createWheelBurst,
  dispatchWheelBurst,
  dispatchWheelBurstAsync,
  type WheelAuthorization,
} from "./interaction-wheel.ts";
import {
  repeatWheelReceipt,
  repeatWheelReceiptAsync,
  routedWheelBurst,
} from "./interaction-wheel-receipts.ts";
import { hoverOwnerFor } from "./interaction-mouse-model.ts";
import { continuePointerDispatch } from "./interaction-pointer-continuation.ts";
import { ignoredInteractionReceipt } from "./interaction-host-validation.ts";
import type { ValidatedNativeHitTest } from "./interaction-native-hit-test.ts";
import { failure } from "../runtime/result.ts";
import { append } from "../runtime/append.ts";

type Receipt = (
  event: InputEvent,
  route: InputInteractionRoute,
  handled: boolean,
  targetId: bigint | null,
  command: CommandInvocation | null,
  keyboard: KeyboardOutcome | null,
  pointer?: PointerOutcome | null,
) => InteractionResult<InputInteractionReceipt>;

export interface InteractionHostDispatchContext {
  readonly dispatchQueue: {
    readonly closed: boolean;
    readonly generation: number;
  };
  readonly dispatchGenerationCurrent: (generation: number) => boolean;
  readonly nativeScope: NativeDispatchScope | undefined;
  readonly authorizeCallbacks: (() => InteractionResult<boolean>) | undefined;
  readonly focusNativeTarget: (nodeId: bigint | null) => InteractionResult<bigint | null>;
  readonly synchronizeRouteAsync: (
    routeGeneration: string,
    dispatchGeneration: number,
  ) => Promise<InteractionResult<boolean>>;
  readonly focus: FocusManager;
  readonly lifecycle: InputInteractionLifecycle;
  readonly lifecycleContext: (dispatchGeneration?: number) => LifecycleContext;
  readonly onMouse: InputInteractionMouseHandler | undefined;
  readonly onMouseAsync: InputInteractionAsyncMouseHandler | undefined;
  readonly onPaste: InputInteractionPasteHandler | undefined;
  readonly onPasteAsync: InputInteractionAsyncPasteHandler | undefined;
  readonly onInputError: InputInteractionHostOptions["onInputError"];
  readonly onPointerContinuation: InputInteractionMouseHandler | undefined;
  readonly operations: InputInteractionHostOperations;
  readonly pointer: PointerRouter;
  readonly receipt: Receipt;
  readonly nativeHitTest: {
    readonly get: () => ValidatedNativeHitTest | null | undefined;
    readonly set: (value: ValidatedNativeHitTest | null | undefined) => void;
  };
  readonly prepareNativeHitTest: (
    event: InputMouseEvent,
  ) => ValidatedNativeHitTest | null | undefined;
  readonly dispatchKey: (event: InputKeyEvent) => InteractionResult<InputInteractionReceipt>;
  readonly dispatchKeyAsync: (
    event: InputKeyEvent,
    dispatchGeneration: number,
  ) => Promise<InteractionResult<InputInteractionReceipt>>;
  readonly dispatchMouse: (
    event: InputMouseEvent,
    wheelDelta?: number,
    wheelDeltaColumn?: number,
    previousFocus?: bigint | null,
    previousHover?: bigint | null,
  ) => InteractionResult<InputInteractionReceipt>;
  readonly dispatchMouseAsync: (
    event: InputMouseEvent,
    dispatchGeneration: number,
    wheelDelta?: number,
    wheelDeltaColumn?: number,
  ) => Promise<InteractionResult<InputInteractionReceipt>>;
  readonly dispatchMouseEventAsync: (
    event: InputMouseEvent,
    dispatchGeneration: number,
    wheelDelta: number,
    wheelDeltaColumn: number,
  ) => Promise<InteractionResult<InputInteractionReceipt>>;
  readonly dispatchFocusAsync: (
    event: InputFocusEvent,
    dispatchGeneration: number,
  ) => Promise<InteractionResult<InputInteractionReceipt>>;
  readonly cancelPointer: () => InteractionResult<unknown>;
  readonly cancelPointerAsync: (dispatchGeneration: number) => Promise<InteractionResult<unknown>>;
  readonly finishDispatch: (
    result: InteractionResult<InputInteractionReceipt>,
    previousFocus: bigint | null,
    previousHover: bigint | null,
  ) => InteractionResult<InputInteractionReceipt>;
}

export function dispatchHostEvent(
  context: InteractionHostDispatchContext,
  event: InputEvent,
): InteractionResult<InputInteractionReceipt> {
  const previousFocus = context.focus.state.focusedNodeId;
  const previousHover = hoverOwnerFor(context.pointer);
  const route = context.operations.synchronizeRoute(event.routeGeneration);
  if (!route.ok) return failure(route.error);
  const previousNativeHitTest = context.nativeHitTest.get();
  context.nativeHitTest.set(
    event.type === "mouse" ? context.prepareNativeHitTest(event) : undefined,
  );
  try {
    let result: InteractionResult<InputInteractionReceipt>;
    switch (event.type) {
      case "key":
        result = context.dispatchKey(event);
        break;
      case "mouse":
        return context.dispatchMouse(
          event,
          event.delta,
          event.deltaColumn ?? 0,
          previousFocus,
          previousHover,
        );
      case "focus":
        result = dispatchInteractionFocus(context.lifecycleContext(), event);
        break;
      case "resize":
        result = dispatchInteractionResize(context.lifecycleContext(), event);
        break;
      case "text":
        result = dispatchInteractionText(context.lifecycleContext(), event);
        break;
      case "paste":
        result = dispatchHostPaste(
          event,
          context.onPaste,
          context.onPasteAsync !== undefined,
          context.focus.state.focusedNodeId,
          context.receipt,
        );
        break;
      case "control":
      case "eof":
      case "reply":
        result = context.receipt(event, "ignored", false, null, null, null);
        break;
      case "error":
        result = dispatchHostError(context, event);
        break;
      case "signal":
        if (event.signal === "suspend") {
          const cancelled = context.cancelPointer();
          if (!cancelled.ok) return failure(cancelled.error);
        }
        result = dispatchInteractionSignal(context.lifecycleContext(), event);
        break;
    }
    return context.finishDispatch(result, previousFocus, previousHover);
  } finally {
    context.nativeHitTest.set(previousNativeHitTest);
  }
}

function dispatchHostError(
  context: InteractionHostDispatchContext,
  event: InputErrorEvent,
): InteractionResult<InputInteractionReceipt> {
  const handler = context.onInputError;
  if (handler === undefined) {
    return context.receipt(event, "ignored", false, null, null, null);
  }
  const handled = invokeInputSync("error", handler, event);
  return handled.ok ? context.receipt(event, "error", handled.value, null, null, null) : handled;
}

function currentDispatch(
  context: InteractionHostDispatchContext,
  event: InputEvent,
  generation: number,
): InteractionResult<InputInteractionReceipt> | null {
  const native = context.nativeScope?.validate();
  if (native !== undefined && !native.ok) return native;
  return context.dispatchGenerationCurrent(generation)
    ? null
    : ignoredInteractionReceipt(event, context.receipt);
}

export async function dispatchHostEventAsync(
  context: InteractionHostDispatchContext,
  event: InputEvent,
  dispatchGeneration: number,
): Promise<InteractionResult<InputInteractionReceipt>> {
  const previousNativeHitTest = context.nativeHitTest.get();
  try {
    const admitted = currentDispatch(context, event, dispatchGeneration);
    if (admitted !== null) return admitted;
    let previousFocus = context.focus.state.focusedNodeId;
    let previousHover = hoverOwnerFor(context.pointer);
    if (event.type === "mouse" && context.operations.pendingPointerCancellation !== null) {
      const cancellation = await context.operations.pendingPointerCancellation;
      if (!cancellation.ok) return failure(cancellation.error);
      const afterCancellation = currentDispatch(context, event, dispatchGeneration);
      if (afterCancellation !== null) return afterCancellation;
    }
    const route = await context.synchronizeRouteAsync(event.routeGeneration, dispatchGeneration);
    const synchronized = currentDispatch(context, event, dispatchGeneration);
    if (synchronized !== null) return synchronized;
    if (!route.ok) {
      if (route.error === ASYNC_INTERACTION_ABORTED)
        return ignoredInteractionReceipt(event, context.receipt);
      return failure(route.error);
    }
    const preparation = context.nativeScope?.prepare?.({
      focusNode: context.focusNativeTarget,
    });
    if (preparation !== undefined) {
      if (!preparation.ok) return preparation;
      previousFocus = context.focus.state.focusedNodeId;
      previousHover = hoverOwnerFor(context.pointer);
    }
    const prepared = currentDispatch(context, event, dispatchGeneration);
    if (prepared !== null) return prepared;
    context.nativeHitTest.set(
      event.type === "mouse" ? context.prepareNativeHitTest(event) : undefined,
    );
    const result = await (async (): Promise<InteractionResult<InputInteractionReceipt>> => {
      switch (event.type) {
        case "key":
          return context.dispatchKeyAsync(event, dispatchGeneration);
        case "mouse":
          return dispatchMouseRecordAsync(context, event, dispatchGeneration);
        case "focus":
          return context.dispatchFocusAsync(event, dispatchGeneration);
        case "resize":
          return dispatchInteractionResizeAsync(
            context.lifecycleContext(dispatchGeneration),
            event,
          );
        case "text":
          return dispatchInteractionTextAsync(context.lifecycleContext(dispatchGeneration), event);
        case "paste":
          return dispatchHostPasteAsync(
            event,
            context.onPasteAsync ?? context.onPaste,
            context.lifecycle,
            context.focus.state.focusedNodeId,
            context.receipt,
          );
        case "control":
        case "eof":
        case "reply":
          return context.receipt(event, "ignored", false, null, null, null);
        case "error":
          return dispatchHostError(context, event);
        case "signal":
        default:
          if (event.signal === "suspend") {
            const cancelled = await context.cancelPointerAsync(dispatchGeneration);
            if (!cancelled.ok) return failure(cancelled.error);
          }
          return dispatchInteractionSignalAsync(
            context.lifecycleContext(dispatchGeneration),
            event,
          );
      }
    })();
    const nativeFailure = context.nativeScope?.failure();
    if (
      nativeFailure !== undefined &&
      nativeFailure !== null &&
      (result.ok || result.error === ASYNC_INTERACTION_ABORTED)
    )
      return failure(nativeFailure);
    if (!result.ok && result.error === ASYNC_INTERACTION_ABORTED) {
      return ignoredInteractionReceipt(event, context.receipt);
    }
    return continuePointerDispatch(
      event,
      context.finishDispatch(result, previousFocus, previousHover),
      context.onPointerContinuation,
      context.authorizeCallbacks,
    );
  } catch (cause: unknown) {
    if (cause instanceof NativeDispatchAuthorityError) return failure(cause.error);
    throw cause;
  } finally {
    context.nativeHitTest.set(previousNativeHitTest);
  }
}

export function dispatchHostBatch(
  context: InteractionHostDispatchContext,
  events: readonly InputEvent[],
): readonly InteractionResult<InputInteractionReceipt>[] {
  const results: InteractionResult<InputInteractionReceipt>[] = [];
  let index = 0;
  while (index < events.length) {
    const burst = createWheelBurst(events, index, (event): WheelAuthorization | null =>
      context.operations.authorizeWheel(event),
    );
    if (burst === null) {
      const event = events[index];
      if (event === undefined) break;
      results.push(dispatchHostEvent(context, event));
      index += 1;
      continue;
    }
    append(
      results,
      dispatchWheelBurst(
        burst,
        (event, delta, deltaColumn) => context.dispatchMouse(event, delta, deltaColumn),
        (event, value) =>
          repeatWheelReceipt(
            event,
            value,
            context.onMouse,
            context.onMouseAsync !== undefined,
            // A repeat of a wheel a binding claimed is claimed too: without the command the
            // caller would scroll the container around the target once more per report.
            (wheelEvent, handled, targetId) =>
              context.receipt(wheelEvent, "pointer", handled, targetId, value.command, null),
          ),
      ),
    );
    index += burst.events.length;
  }
  return Object.freeze(results);
}

export async function dispatchHostBatchAsync(
  context: InteractionHostDispatchContext,
  events: readonly InputEvent[],
  queueGeneration: number,
  dispatchGeneration: number,
): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
  const results: InteractionResult<InputInteractionReceipt>[] = [];
  let index = 0;
  while (index < events.length) {
    if (
      context.dispatchQueue.closed ||
      !context.dispatchGenerationCurrent(dispatchGeneration) ||
      context.dispatchQueue.generation !== queueGeneration
    ) {
      append(
        results,
        events.slice(index).map((event) => ignoredInteractionReceipt(event, context.receipt)),
      );
      break;
    }
    const burst = createWheelBurst(events, index, (event): WheelAuthorization | null =>
      context.operations.authorizeWheel(event),
    );
    if (burst === null) {
      const event = events[index];
      if (event === undefined) break;
      results.push(await dispatchHostEventAsync(context, event, dispatchGeneration));
      index += 1;
      continue;
    }
    append(
      results,
      await dispatchWheelBurstAsync(
        burst,
        (event, delta, deltaColumn) =>
          context.dispatchMouseAsync(event, dispatchGeneration, delta, deltaColumn),
        (event, value) => repeatWheelAsync(context, event, value),
      ),
    );
    index += burst.events.length;
  }
  return Object.freeze(results);
}

function repeatWheelAsync(
  context: InteractionHostDispatchContext,
  event: InputMouseEvent,
  first: InputInteractionReceipt,
): Promise<InteractionResult<InputInteractionReceipt>> {
  return repeatWheelReceiptAsync(
    event,
    first,
    context.onMouse,
    context.onMouseAsync,
    context.lifecycle,
    (wheelEvent, handled, targetId) =>
      context.receipt(wheelEvent, "pointer", handled, targetId, first.command, null),
  );
}

async function dispatchMouseRecordAsync(
  context: InteractionHostDispatchContext,
  event: InputMouseEvent,
  dispatchGeneration: number,
): Promise<InteractionResult<InputInteractionReceipt>> {
  const routed = routedWheelBurst(event);
  if (routed === undefined) {
    return context.dispatchMouseEventAsync(
      event,
      dispatchGeneration,
      event.delta,
      event.deltaColumn ?? 0,
    );
  }
  const receipts = await dispatchWheelBurstAsync(
    routed.admit(),
    (first, delta, deltaColumn) =>
      context.dispatchMouseEventAsync(first, dispatchGeneration, delta, deltaColumn),
    (repeated, value) => repeatWheelAsync(context, repeated, value),
  );
  routed.receipts = receipts;
  return receipts[0] ?? ignoredInteractionReceipt(event, context.receipt);
}
