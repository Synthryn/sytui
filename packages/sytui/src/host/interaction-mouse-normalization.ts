import type { InteractionResult } from "../core/interaction-shared.ts";
import type { PointerOutcome } from "../core/interaction-pointer.ts";
import type { InputMouseEvent } from "./input-types.ts";
import { ASYNC_INTERACTION_ABORTED } from "./interaction-lifecycle.ts";
import { captureDragPointer } from "./interaction-mouse-capture.ts";
import {
  commitHoverOwner,
  LEGACY_POINTER_ID,
  type MouseDispatchOptions,
  type PreparedMouseEvent,
} from "./interaction-mouse-model.ts";
import { dispatchPointerLifecycle, nextActivePointerState } from "./interaction-pointer-state.ts";
import {
  pointerAncestry,
  pointerFocusDeclined,
  pointerFocusTarget,
} from "./interaction-pointer-focus.ts";
import { forgetPointerFocus, rememberPointerFocus } from "./interaction-pointer-focus-pending.ts";
import { pointerInput, pointerMetadata } from "./interaction-event-normalization.ts";
import { success, failure } from "../runtime/result.ts";

export function prepareMouseEvent<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  wheelDelta: number,
  wheelDeltaColumn: number,
): InteractionResult<PreparedMouseEvent> {
  const pointer = pointerMetadata(
    event,
    wheelDelta,
    wheelDeltaColumn,
    options.activePointer ?? undefined,
  );
  const input = pointerInput(event, pointer, options.activePointer?.button);
  const button = input.kind === "wheel" ? null : input.button;
  if ((event.action === "move" || event.action === "release") && input.kind === "pointer") {
    const captured = captureDragPointer(options, button, event);
    if (!captured.ok) return captured;
  }
  const outcome = dispatchPointerLifecycle(options.pointer, input, options.authorizeCallbacks);
  if (!outcome.ok) {
    if (event.action === "release") options.setActivePointer(null);
    return failure(outcome.error);
  }
  if (event.action === "press") {
    const focused = focusMouseTarget(options, outcome.value);
    if (!focused.ok) {
      const rolledBack = options.pointer.cancel(event.pointerId ?? LEGACY_POINTER_ID);
      options.setActivePointer(null);
      options.setPointerMetadata(null);
      if (!rolledBack.ok) return failure(rolledBack.error);
      return failure(focused.error);
    }
  }
  const activePointer = nextActivePointerState(event, outcome.value, options.activePointer);
  options.setActivePointer(activePointer);
  if (input.kind === "pointer") {
    options.setPointerMetadata(activePointer === null ? null : pointer);
  }
  if (event.action !== "move" || options.activePointer !== null) {
    commitHoverOwner(options.pointer, outcome.value.ownerId);
  }
  return success({
    activePointer: options.activePointer,
    event,
    pointer,
    input,
    button,
    outcome: outcome.value,
  });
}

export async function prepareMouseEventAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  wheelDelta: number,
  wheelDeltaColumn: number,
): Promise<InteractionResult<PreparedMouseEvent>> {
  const pointer = pointerMetadata(
    event,
    wheelDelta,
    wheelDeltaColumn,
    options.activePointer ?? undefined,
  );
  const input = pointerInput(event, pointer, options.activePointer?.button);
  const button = input.kind === "wheel" ? null : input.button;
  if ((event.action === "move" || event.action === "release") && input.kind === "pointer") {
    const captured = captureDragPointer(options, button, event);
    if (!captured.ok) return captured;
  }
  const outcome = dispatchPointerLifecycle(options.pointer, input, options.authorizeCallbacks);
  if (!outcome.ok) {
    if (event.action === "release") options.setActivePointer(null);
    return failure(outcome.error);
  }
  if (event.action === "press") {
    const focused = await focusMouseTargetAsync(options, outcome.value);
    if (options.isCurrent?.() === false) return failure(ASYNC_INTERACTION_ABORTED);
    if (!focused.ok) {
      const rolledBack = options.pointer.cancel(event.pointerId ?? LEGACY_POINTER_ID);
      options.setActivePointer(null);
      options.setPointerMetadata(null);
      if (!rolledBack.ok) return failure(rolledBack.error);
      return failure(focused.error);
    }
  }
  const activePointer = nextActivePointerState(event, outcome.value, options.activePointer);
  options.setActivePointer(activePointer);
  if (input.kind === "pointer") {
    options.setPointerMetadata(activePointer === null ? null : pointer);
  }
  if (event.action !== "move" || options.activePointer !== null) {
    commitHoverOwner(options.pointer, outcome.value.ownerId);
  }
  return success({
    activePointer: options.activePointer,
    event,
    pointer,
    input,
    button,
    outcome: outcome.value,
  });
}

function focusMouseTarget<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  outcome: PointerOutcome,
): InteractionResult<boolean> {
  if (outcome.targetId === null || outcome.ownerId === null) return success(false);
  if (!options.pointerTargetAllowed(outcome.targetId, outcome.ownerId)) {
    return success(false);
  }
  const focusTargetId = pointerFocusTarget(options.dispatcher, outcome.targetId, outcome.ownerId);
  if (focusTargetId === null) {
    // An opted-out control (Composer Send) is not an unresolved roving press to finish later.
    if (pointerFocusDeclined(options.dispatcher, outcome.targetId, outcome.ownerId))
      forgetPointerFocus(options.focus);
    else rememberPointerFocus(options.focus, pointerAncestry(options.dispatcher, outcome.targetId));
    return success(false);
  }
  // A click on a focusable control supersedes any earlier unresolved row press.
  forgetPointerFocus(options.focus);
  // Beside an open modal the nearest focusable ancestor is the inert page: focus stays inside.
  if (!options.focus.allowsNode(focusTargetId)) return success(false);
  if (options.focus.state.focusedNodeId === focusTargetId) return success(false);
  const beforeFocus = options.beforeFocus?.() ?? success(true);
  if (!beforeFocus.ok) return beforeFocus;
  const focused = options.focus.focus(focusTargetId);
  return focused.ok ? success(true) : failure(focused.error);
}

async function focusMouseTargetAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  outcome: PointerOutcome,
): Promise<InteractionResult<boolean>> {
  if (outcome.targetId === null || outcome.ownerId === null) return success(false);
  if (!options.pointerTargetAllowed(outcome.targetId, outcome.ownerId)) {
    return success(false);
  }
  const focusTargetId = pointerFocusTarget(options.dispatcher, outcome.targetId, outcome.ownerId);
  if (focusTargetId === null) {
    // An opted-out control (Composer Send) is not an unresolved roving press to finish later.
    if (pointerFocusDeclined(options.dispatcher, outcome.targetId, outcome.ownerId))
      forgetPointerFocus(options.focus);
    else rememberPointerFocus(options.focus, pointerAncestry(options.dispatcher, outcome.targetId));
    return success(false);
  }
  // A click on a focusable control supersedes any earlier unresolved row press.
  forgetPointerFocus(options.focus);
  // Beside an open modal the nearest focusable ancestor is the inert page: focus stays inside.
  if (!options.focus.allowsNode(focusTargetId)) return success(false);
  if (options.focus.state.focusedNodeId === focusTargetId) return success(false);
  const beforeFocus =
    options.beforeFocusAsync === undefined
      ? (options.beforeFocus?.() ?? success(true))
      : await options.beforeFocusAsync();
  if (options.isCurrent?.() === false) return failure(ASYNC_INTERACTION_ABORTED);
  if (!beforeFocus.ok) return beforeFocus;
  const focused = options.focus.focus(focusTargetId);
  return focused.ok ? success(true) : failure(focused.error);
}
