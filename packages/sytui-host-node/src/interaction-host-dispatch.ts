import {
  type CommandInvocation,
  type FocusManager,
  type InteractionResult,
  type KeyboardOutcome,
  type PointerOutcome,
  type PointerRouter,
} from "@sytui/core";
import type {
  InputFocusEvent,
  InputInteractionReceipt,
  InputInteractionRoute,
  InputKeyEvent,
  InputMouseEvent,
  InputParserEvent,
} from "./index.ts";
import type {
  InputInteractionAsyncPasteHandler,
  InputInteractionAsyncMouseHandler,
  InputInteractionMouseHandler,
  InputInteractionPasteHandler,
} from "./interaction-host.ts";
import type { InputInteractionLifecycle } from "./interaction-handlers.ts";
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
import { repeatWheelReceipt, repeatWheelReceiptAsync } from "./interaction-wheel-receipts.ts";
import { hoverOwnerFor } from "./interaction-mouse.ts";
import { continuePointerDispatch } from "./interaction-pointer-continuation.ts";
import { failure } from "./interaction-dispatch-support.ts";
import { ignoredInteractionReceipt } from "./interaction-host-validation.ts";
import type { ValidatedNativeHitTest } from "./interaction-native-hit-test.ts";

type Receipt = (
  event: InputParserEvent,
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
  readonly focus: FocusManager;
  readonly lifecycle: InputInteractionLifecycle;
  readonly lifecycleContext: (dispatchGeneration?: number) => LifecycleContext;
  readonly onMouse: InputInteractionMouseHandler | undefined;
  readonly onMouseAsync: InputInteractionAsyncMouseHandler | undefined;
  readonly onPaste: InputInteractionPasteHandler | undefined;
  readonly onPasteAsync: InputInteractionAsyncPasteHandler | undefined;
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
  event: InputParserEvent,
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
      case "error":
      case "reply":
        result = context.receipt(event, "ignored", false, null, null, null);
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

export async function dispatchHostEventAsync(
  context: InteractionHostDispatchContext,
  event: InputParserEvent,
  dispatchGeneration: number,
): Promise<InteractionResult<InputInteractionReceipt>> {
  if (!context.dispatchGenerationCurrent(dispatchGeneration)) {
    return ignoredInteractionReceipt(event, context.receipt);
  }
  const previousFocus = context.focus.state.focusedNodeId;
  const previousHover = hoverOwnerFor(context.pointer);
  if (event.type === "mouse" && context.operations.pendingPointerCancellation !== null) {
    const cancellation = await context.operations.pendingPointerCancellation;
    if (!cancellation.ok) return failure(cancellation.error);
    if (!context.dispatchGenerationCurrent(dispatchGeneration)) {
      return ignoredInteractionReceipt(event, context.receipt);
    }
  }
  const route = await context.operations.synchronizeRouteAsync(
    event.routeGeneration,
    dispatchGeneration,
  );
  if (!route.ok) {
    if (route.error === ASYNC_INTERACTION_ABORTED)
      return ignoredInteractionReceipt(event, context.receipt);
    return failure(route.error);
  }
  if (!context.dispatchGenerationCurrent(dispatchGeneration)) {
    return ignoredInteractionReceipt(event, context.receipt);
  }
  const previousNativeHitTest = context.nativeHitTest.get();
  context.nativeHitTest.set(
    event.type === "mouse" ? context.prepareNativeHitTest(event) : undefined,
  );
  try {
    const result = await (async (): Promise<InteractionResult<InputInteractionReceipt>> => {
      switch (event.type) {
        case "key":
          return context.dispatchKeyAsync(event, dispatchGeneration);
        case "mouse":
          return context.dispatchMouseEventAsync(
            event,
            dispatchGeneration,
            event.delta,
            event.deltaColumn ?? 0,
          );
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
        case "error":
        case "reply":
          return context.receipt(event, "ignored", false, null, null, null);
        case "signal":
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
    if (!result.ok && result.error === ASYNC_INTERACTION_ABORTED) {
      return ignoredInteractionReceipt(event, context.receipt);
    }
    return continuePointerDispatch(
      event,
      context.finishDispatch(result, previousFocus, previousHover),
      context.onPointerContinuation,
    );
  } finally {
    context.nativeHitTest.set(previousNativeHitTest);
  }
}

export function dispatchHostBatch(
  context: InteractionHostDispatchContext,
  events: readonly InputParserEvent[],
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
    results.push(
      ...dispatchWheelBurst(
        burst,
        (event, delta, deltaColumn) => context.dispatchMouse(event, delta, deltaColumn),
        (event, value) =>
          repeatWheelReceipt(
            event,
            value,
            context.onMouse,
            context.onMouseAsync !== undefined,
            (wheelEvent, handled, targetId) =>
              context.receipt(wheelEvent, "pointer", handled, targetId, null, null),
          ),
      ),
    );
    index += burst.events.length;
  }
  return Object.freeze(results);
}

export async function dispatchHostBatchAsync(
  context: InteractionHostDispatchContext,
  events: readonly InputParserEvent[],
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
      results.push(
        ...events.slice(index).map((event) => ignoredInteractionReceipt(event, context.receipt)),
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
    results.push(
      ...(await dispatchWheelBurstAsync(
        burst,
        (event, delta, deltaColumn) =>
          context.dispatchMouseAsync(event, dispatchGeneration, delta, deltaColumn),
        (event, value) =>
          repeatWheelReceiptAsync(
            event,
            value,
            context.onMouse,
            context.onMouseAsync,
            context.lifecycle,
            (wheelEvent, handled, targetId) =>
              context.receipt(wheelEvent, "pointer", handled, targetId, null, null),
          ),
      )),
    );
    index += burst.events.length;
  }
  return Object.freeze(results);
}
