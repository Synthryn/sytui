import {
  type CommandInvocation,
  type InteractionResult,
  type PointerOutcome,
  type PointerRouter,
} from "@sytui/core";
import type { InputMouseEvent } from "./input-parser-types.ts";
import { normalizedPointerCommandGesture } from "./interaction-event-normalization.ts";
import {
  handlerError,
  invokeCommandAsync,
  invokeCommandSync,
  invokeInputSync,
  runInputCallback,
  interactionCallbackSignal,
  acknowledgeInteractionWorkFailure,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";
import { ASYNC_INTERACTION_ABORTED } from "./interaction-lifecycle.ts";
import {
  createCommandContext,
  dispatchPointerCommand,
  hasPointerCommandRoute,
  failure,
  success,
} from "./interaction-dispatch-support.ts";
import {
  HOVER_ABORTED,
  hoverMotionQueues,
  type HoverFallbackOperation,
  type HoverMotionQueue,
  type InputAsyncMouseHandler,
  type InputMouseHandlerResult,
  type MouseDispatchOptions,
  type PreparedMouseEvent,
  retireHoverMotionQueue,
  commitHoverOwner,
} from "./interaction-mouse-model.ts";
import {
  completeMouseReceipt,
  dispatchMouseFallback,
  dispatchMouseFallbackAsync,
  hasMousePointerRoute,
  inputMouseButton,
  pointerCommandOwner,
  pointerCommandTarget,
} from "./interaction-mouse-utils.ts";
import { needsPointerCommand } from "./interaction-pointer-state.ts";
import { hoverTarget, validateMouseEvent } from "./interaction-mouse-validation.ts";
import { prepareMouseEvent, prepareMouseEventAsync } from "./interaction-mouse-normalization.ts";

export function dispatchMouseEvent<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  wheelDelta: number = event.delta,
  wheelDeltaColumn: number = event.deltaColumn ?? 0,
): InteractionResult<Receipt> {
  const validation = validateMouseEvent(options.activePointer, event, wheelDelta, wheelDeltaColumn);
  if (validation.kind === "error") return failure(validation.error);
  if (validation.kind === "receipt") return options.receipt(event, false, null, null, null);
  if (validation.kind === "hover") return dispatchBareHover(options, event);
  const prepared = prepareMouseEvent(options, event, wheelDelta, wheelDeltaColumn);
  if (!prepared.ok) return prepared;
  const command = dispatchMouseCommand(options, prepared.value);
  if (!command.ok) return command;
  const mouseHandled = dispatchMouseFallback(options, event, command.value);
  if (!mouseHandled.ok) return mouseHandled;
  return completeMouseReceipt(options, prepared.value, command.value, mouseHandled.value);
}

export async function dispatchMouseEventAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  wheelDelta: number = event.delta,
  wheelDeltaColumn: number = event.deltaColumn ?? 0,
): Promise<InteractionResult<Receipt>> {
  if (options.isCurrent?.() === false) {
    return options.receipt(event, false, null, null, null);
  }
  const validation = validateMouseEvent(options.activePointer, event, wheelDelta, wheelDeltaColumn);
  if (validation.kind === "error") return Promise.resolve(failure(validation.error));
  if (validation.kind === "receipt") {
    return Promise.resolve(options.receipt(event, false, null, null, null));
  }
  if (validation.kind === "hover") {
    return Promise.resolve(dispatchBareHoverAsync(options, event));
  }
  const prepared = await prepareMouseEventAsync(options, event, wheelDelta, wheelDeltaColumn);
  if (!prepared.ok) {
    if (prepared.error === ASYNC_INTERACTION_ABORTED) {
      return options.receipt(event, false, null, null, null);
    }
    return prepared;
  }
  if (options.isCurrent?.() === false) {
    return options.receipt(event, false, null, null, null);
  }
  const command = await dispatchMouseCommandAsync(options, prepared.value);
  if (!command.ok) return command;
  const mouseHandled = await dispatchMouseFallbackAsync(options, event, command.value);
  if (!mouseHandled.ok) return mouseHandled;
  return completeMouseReceipt(options, prepared.value, command.value, mouseHandled.value);
}

function dispatchBareHover<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
): InteractionResult<Receipt> {
  const hit = options.hitTester.hitTest(event.column, event.row);
  if (!hit.ok) return failure(hit.error);
  const target = hoverTarget(options, hit.value);
  const nextOwnerId = target?.ownerId ?? null;
  const changed = commitHoverOwner(options.pointer, nextOwnerId).invalidatedNodeIds.length > 0;
  const pointer: PointerOutcome = Object.freeze({
    activated: false,
    cancelled: false,
    captured: false,
    event: null,
    ownerId: nextOwnerId,
    targetId: target?.targetId ?? null,
  });
  const fallback = invokeInputSync(
    "mouse",
    options.onMouse,
    event,
    options.onMouseAsync !== undefined,
  );
  if (!fallback.ok) return fallback;
  return options.receipt(event, changed || fallback.value, target?.targetId ?? null, null, pointer);
}

function dispatchBareHoverAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
): InteractionResult<Receipt> {
  const hit = options.hitTester.hitTest(event.column, event.row);
  if (!hit.ok) return failure(hit.error);
  const target = hoverTarget(options, hit.value);
  const nextOwnerId = target?.ownerId ?? null;
  const changed = commitHoverOwner(options.pointer, nextOwnerId).invalidatedNodeIds.length > 0;
  const pointer: PointerOutcome = Object.freeze({
    activated: false,
    cancelled: false,
    captured: false,
    event: null,
    ownerId: nextOwnerId,
    targetId: target?.targetId ?? null,
  });
  const fallback = dispatchHoverFallbackAsync(options, event);
  if (!fallback.ok) return fallback;
  return options.receipt(event, changed || fallback.value, target?.targetId ?? null, null, pointer);
}

function dispatchHoverFallbackAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
): InteractionResult<boolean> {
  if (options.onMouseAsync === undefined) {
    return invokeInputSync("mouse", options.onMouse, event);
  }
  if (options.lifecycle !== undefined && interactionCallbackSignal(options.lifecycle).aborted)
    return success(false);
  const queue =
    hoverMotionQueues.get(options.pointer) ??
    createHoverMotionQueue(options.pointer, options.lifecycle);
  hoverMotionQueues.set(options.pointer, queue);
  if (queue.failure !== null) {
    const error = queue.failure;
    queue.failure = null;
    if (options.lifecycle !== undefined)
      acknowledgeInteractionWorkFailure(interactionCallbackSignal(options.lifecycle), queue);
    retireHoverMotionQueue(options.pointer, queue);
    return failure(error);
  }
  if (queue.aborted) return success(false);
  if (queue.running) {
    queue.pending = Object.freeze({
      event,
      handler: options.onMouseAsync,
      lifecycle: options.lifecycle,
    });
    return success(false);
  }
  queue.running = true;
  const operation = startHoverFallback(options.onMouseAsync, event, options.lifecycle, queue);
  if (!operation.ok) {
    queue.running = false;
    const error = queue.failure ?? operation.error;
    queue.failure = null;
    if (options.lifecycle !== undefined)
      acknowledgeInteractionWorkFailure(interactionCallbackSignal(options.lifecycle), queue);
    retireHoverMotionQueue(options.pointer, queue);
    return failure(error);
  }
  const fallback = operation.value;
  if (fallback.value === HOVER_ABORTED) {
    queue.running = false;
    retireHoverMotionQueue(options.pointer, queue);
    return success(false);
  }
  if (!isPromiseLike(fallback.value)) {
    fallback.release();
    queue.running = false;
    retireHoverMotionQueue(options.pointer, queue);
    return success(fallback.value !== false);
  }
  queue.currentRelease = fallback.release;
  void fallback.value.then(normalizeHoverResult).then(
    (result) => settleHoverFallback(options.pointer, queue, result),
    (cause: unknown) =>
      settleHoverFallback(options.pointer, queue, failure(handlerError("mouse", cause))),
  );
  return success(false);
}

function startHoverFallback(
  handler: InputAsyncMouseHandler,
  event: InputMouseEvent,
  lifecycle: InputInteractionLifecycle | undefined,
  queue: HoverMotionQueue,
): InteractionResult<HoverFallbackOperation> {
  if (lifecycle !== undefined && interactionCallbackSignal(lifecycle).aborted) {
    return success({ value: HOVER_ABORTED, release: () => undefined });
  }
  try {
    const result = runInputCallback(
      () => handler(event, lifecycle === undefined ? undefined : { signal: lifecycle.signal }),
      lifecycle,
      {
        receipt: queue,
        park: (cause) => {
          queue.failure ??= handlerError("mouse", cause);
          queue.pending = null;
        },
      },
    );
    return success({ value: result, release: () => undefined });
  } catch (cause: unknown) {
    return failure(handlerError("mouse", cause));
  }
}

function settleHoverFallback(
  pointer: PointerRouter,
  queue: HoverMotionQueue,
  result: InteractionResult<InputMouseHandlerResult>,
): void {
  queue.currentRelease = undefined;
  if (queue.aborted) {
    queue.pending = null;
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
    return;
  }
  if (!result.ok || queue.failure !== null) {
    queue.pending = null;
    queue.running = false;
    if (queue.failure === null) retireHoverMotionQueue(pointer, queue);
    return;
  }
  const pending = queue.pending;
  queue.pending = null;
  if (pending === null) {
    queue.running = false;
    if (queue.failure === null) retireHoverMotionQueue(pointer, queue);
    return;
  }
  if (pending.lifecycle !== undefined && interactionCallbackSignal(pending.lifecycle).aborted) {
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
    return;
  }
  const operation = startHoverFallback(pending.handler, pending.event, pending.lifecycle, queue);
  if (!operation.ok) {
    queue.failure ??= operation.error;
    queue.pending = null;
    queue.running = false;
    return;
  }
  const fallback = operation.value;
  if (fallback.value === HOVER_ABORTED) {
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
    return;
  }
  if (!isPromiseLike(fallback.value)) {
    fallback.release();
    settleHoverFallback(pointer, queue, success(fallback.value));
    return;
  }
  queue.currentRelease = fallback.release;
  void fallback.value.then(normalizeHoverResult).then(
    (next) => settleHoverFallback(pointer, queue, next),
    (cause: unknown) => settleHoverFallback(pointer, queue, failure(handlerError("mouse", cause))),
  );
}

function createHoverMotionQueue(
  pointer: PointerRouter,
  lifecycle: InputInteractionLifecycle | undefined,
): HoverMotionQueue {
  const queue: HoverMotionQueue = {
    failure: null,
    pending: null,
    running: false,
    aborted: false,
    currentRelease: undefined,
    removeAbortListener: undefined,
  };
  if (lifecycle === undefined) return queue;
  const abort = (): void => {
    queue.aborted = true;
    queue.pending = null;
    queue.failure = null;
    queue.currentRelease = undefined;
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
  };
  const signal = interactionCallbackSignal(lifecycle);
  signal.addEventListener("abort", abort, { once: true });
  queue.removeAbortListener = () => signal.removeEventListener("abort", abort);
  if (signal.aborted) abort();
  return queue;
}

function normalizeHoverResult(
  result: InputMouseHandlerResult,
): InteractionResult<InputMouseHandlerResult> {
  return success(result);
}

function isPromiseLike(
  value: InputMouseHandlerResult | Promise<InputMouseHandlerResult>,
): value is Promise<InputMouseHandlerResult> {
  return typeof value === "object" && value !== null && "then" in value;
}

function dispatchMouseCommand<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  prepared: PreparedMouseEvent,
): InteractionResult<CommandInvocation | null> {
  const { pointer, button } = prepared;
  const gesture = pointerCommandGesture(options, prepared);
  if (gesture === null) return success(null);
  const targetId = pointerCommandTarget(prepared);
  const ownerId = pointerCommandOwner(prepared);
  const command = dispatchPointerCommand(
    options.commands,
    options.dispatcher,
    options.focus,
    gesture,
    button,
    targetId,
    ownerId,
    pointer,
    options.pointerTargetAllowed,
    options.authorizeCallbacks,
  );
  if (!command.ok) return command;
  if (command.value === null) return command;
  const handler = invokeCommandSync(
    options.onCommand,
    command.value,
    options.onCommandAsync !== undefined,
  );
  return handler.ok ? command : handler;
}

async function dispatchMouseCommandAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  prepared: PreparedMouseEvent,
): Promise<InteractionResult<CommandInvocation | null>> {
  const { pointer, button } = prepared;
  const gesture = pointerCommandGesture(options, prepared);
  if (gesture === null) return success(null);
  const targetId = pointerCommandTarget(prepared);
  const ownerId = pointerCommandOwner(prepared);
  const command = dispatchPointerCommand(
    options.commands,
    options.dispatcher,
    options.focus,
    gesture,
    button,
    targetId,
    ownerId,
    pointer,
    options.pointerTargetAllowed,
    options.authorizeCallbacks,
  );
  if (!command.ok) return command;
  if (command.value === null) return command;
  const handler = await invokeCommandAsync(
    options.onCommandAsync ?? options.onCommand,
    command.value,
    options.lifecycle,
  );
  return handler.ok ? command : handler;
}

function pointerCommandGesture<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  prepared: PreparedMouseEvent,
): "activate" | "context" | "drag" | "scroll" | null {
  const { event, outcome, button } = prepared;
  const targetId = pointerCommandTarget(prepared);
  const ownerId = pointerCommandOwner(prepared);
  const releaseGesture = normalizedPointerCommandGesture(event, inputMouseButton(button));
  const hasPointerRoute = (gesture: "activate" | "context" | "drag"): boolean =>
    button !== null && hasMousePointerRoute(options, gesture, button, targetId, ownerId);
  const hasDragRoute = hasPointerRoute("drag");
  const hasReleaseRoute =
    releaseGesture === "activate" || releaseGesture === "context"
      ? button !== null &&
        hasPointerCommandRoute(
          options.commands,
          options.dispatcher,
          options.focus,
          releaseGesture,
          button,
          targetId,
          ownerId,
          createCommandContext(options.focus, "pointer"),
          (target, owner) =>
            (event.action !== "press" || owner === targetId) &&
            options.pointerTargetAllowed(target, owner),
        )
      : false;

  // A target may expose both click and drag routes. Keep drag-only press
  // callbacks, but let an un-captured release resolve the click route.
  if (event.action === "move" && hasDragRoute) return "drag";
  if (event.action === "press" && hasDragRoute && !hasReleaseRoute) return "drag";
  if (event.action === "release") {
    if (outcome.captured && hasDragRoute) return "drag";
    if (outcome.activated && hasReleaseRoute) return releaseGesture;
    if (hasDragRoute) return "drag";
  }
  if (!needsPointerCommand(event, outcome)) return null;
  return normalizedPointerCommandGesture(event, inputMouseButton(button));
}

/** Cancel one active drag and emit its final semantic command when registered. */
