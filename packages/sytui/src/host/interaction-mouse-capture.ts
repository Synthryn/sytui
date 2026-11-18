import { cancelInteractionPointer } from "../core/interaction-admission-private.ts";
import type {
  InteractionResult,
  PointerButton,
  PointerEventMetadata,
} from "../core/interaction-shared.ts";
import type { PointerOutcome } from "../core/interaction-pointer.ts";
import type { InputMouseEvent } from "./input-types.ts";
import { invokeCommandAsync, invokeCommandSync } from "./interaction-handlers.ts";
import { dispatchPointerCommand } from "./interaction-dispatch-support.ts";
import {
  hoverMotionQueues,
  hoverOwners,
  LEGACY_POINTER_ID,
  retireHoverMotionQueue,
  type MouseDispatchOptions,
} from "./interaction-mouse-model.ts";
import {
  cancellationMetadata,
  hasMousePointerRoute,
  inputMouseButtonValue,
} from "./interaction-mouse-utils.ts";
import { success, failure } from "../runtime/result.ts";

export function captureDragPointer<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  button: PointerButton,
  event: InputMouseEvent,
): InteractionResult<boolean> {
  const activePointer = options.activePointer;
  if (activePointer === null || button === null) return success(false);
  const hit = options.hitTester.hitTest(event.column, event.row);
  if (!hit.ok) return hit;
  if (hit.value?.ownerId === activePointer.ownerId) return success(false);
  if (
    !hasMousePointerRoute(options, "drag", button, activePointer.targetId, activePointer.ownerId)
  ) {
    return success(false);
  }
  const captured = options.pointer.capture(activePointer.pointerId, activePointer.targetId);
  return captured.ok ? captured : success(false);
}

/** Cancel one active drag and emit its final semantic command when registered. */
export function dispatchPointerCancellation<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  lastPointerMetadata: PointerEventMetadata | null,
): InteractionResult<PointerOutcome> {
  const activePointer = options.activePointer;
  const cancelled = cancelInteractionPointer(
    options.pointer,
    activePointer?.pointerId ?? LEGACY_POINTER_ID,
    options.authorizeCallbacks,
  );
  clearPointerCancellationState(options);
  if (!cancelled.ok) return cancelled;
  if (activePointer === null || cancelled.value.ownerId === null) return cancelled;
  const button = inputMouseButtonValue(activePointer.button);
  if (button === null) return cancelled;
  const pointer = cancellationMetadata(activePointer, lastPointerMetadata);
  if (
    !hasMousePointerRoute(
      options,
      "drag",
      button,
      cancelled.value.targetId,
      cancelled.value.ownerId,
    )
  ) {
    return cancelled;
  }
  const command = dispatchPointerCommand(
    options.commands,
    options.dispatcher,
    options.focus,
    "drag",
    button,
    cancelled.value.targetId,
    cancelled.value.ownerId,
    pointer,
    options.pointerTargetAllowed,
    options.authorizeCallbacks,
  );
  if (!command.ok) return command;
  if (command.value === null) return cancelled;
  const allowed = options.authorizeCallbacks?.();
  if (allowed !== undefined && !allowed.ok) return failure(allowed.error);
  const handler = invokeCommandSync(
    options.onCommand,
    command.value,
    options.onCommandAsync !== undefined,
  );
  return handler.ok ? cancelled : failure(handler.error);
}

/** Cancel one active drag and await its final semantic command. */
export async function dispatchPointerCancellationAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  lastPointerMetadata: PointerEventMetadata | null,
): Promise<InteractionResult<PointerOutcome>> {
  const activePointer = options.activePointer;
  const cancelled = cancelInteractionPointer(
    options.pointer,
    activePointer?.pointerId ?? LEGACY_POINTER_ID,
    options.authorizeCallbacks,
  );
  clearPointerCancellationState(options);
  if (!cancelled.ok) return cancelled;
  if (activePointer === null || cancelled.value.ownerId === null) return cancelled;
  const button = inputMouseButtonValue(activePointer.button);
  if (button === null) return cancelled;
  const pointer = cancellationMetadata(activePointer, lastPointerMetadata);
  if (
    !hasMousePointerRoute(
      options,
      "drag",
      button,
      cancelled.value.targetId,
      cancelled.value.ownerId,
    )
  ) {
    return cancelled;
  }
  const command = dispatchPointerCommand(
    options.commands,
    options.dispatcher,
    options.focus,
    "drag",
    button,
    cancelled.value.targetId,
    cancelled.value.ownerId,
    pointer,
    options.pointerTargetAllowed,
    options.authorizeCallbacks,
  );
  if (!command.ok) return command;
  if (command.value === null) return cancelled;
  const handler = await invokeCommandAsync(
    options.onCommandAsync ?? options.onCommand,
    command.value,
    options.lifecycle,
  );
  return handler.ok ? cancelled : failure(handler.error);
}

function clearPointerCancellationState<Receipt>(options: MouseDispatchOptions<Receipt>): void {
  options.setActivePointer(null);
  options.setPointerMetadata(null);
  hoverOwners.get(options.pointer)?.reset();
  const queue = hoverMotionQueues.get(options.pointer);
  if (queue !== undefined) {
    queue.failure = null;
    queue.pending = null;
    if (!queue.running) retireHoverMotionQueue(options.pointer, queue);
  }
}
