import {
  type CommandInvocation,
  type InteractionResult,
  type PointerButton,
  type PointerEventMetadata,
} from "../core/interaction-shared.ts";
import type { InputMouseEvent } from "./input-types.ts";
import { invokeInputAsync, invokeInputSync } from "./interaction-handlers.ts";
import { createCommandContext, hasPointerCommandRoute } from "./interaction-dispatch-support.ts";
import type { ActivePointerState } from "./interaction-pointer-state.ts";
import type { MouseDispatchOptions, PreparedMouseEvent } from "./interaction-mouse-model.ts";
import { success } from "../runtime/result.ts";

export function pointerCommandTarget(prepared: PreparedMouseEvent): bigint | null {
  if (
    prepared.activePointer !== null &&
    (prepared.event.action === "move" || prepared.event.action === "release") &&
    !prepared.outcome.captured
  ) {
    return prepared.activePointer.targetId;
  }
  return prepared.outcome.targetId;
}

export function pointerCommandOwner(prepared: PreparedMouseEvent): bigint | null {
  if (
    prepared.activePointer !== null &&
    (prepared.event.action === "move" || prepared.event.action === "release")
  ) {
    return prepared.activePointer.ownerId;
  }
  return prepared.outcome.ownerId;
}

export function hasMousePointerRoute<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  gesture: "activate" | "context" | "drag",
  button: PointerButton,
  targetId: bigint | null,
  ownerId: bigint | null,
): boolean {
  return hasPointerCommandRoute(
    options.commands,
    options.dispatcher,
    options.focus,
    gesture,
    button,
    targetId,
    ownerId,
    createCommandContext(options.focus, "pointer"),
    options.pointerTargetAllowed,
  );
}

export function cancellationMetadata(
  activePointer: ActivePointerState,
  lastPointerMetadata: PointerEventMetadata | null,
): PointerEventMetadata {
  if (lastPointerMetadata !== null) {
    return Object.freeze({ ...lastPointerMetadata, phase: "cancel" });
  }
  return Object.freeze({
    phase: "cancel",
    column: activePointer.column,
    row: activePointer.row,
    deltaColumn: 0,
    deltaRow: 0,
    modifiers: Object.freeze([]),
  });
}

export function inputMouseButton(button: PointerButton): InputMouseEvent["button"] {
  if (button === null) return "none";
  return button === "auxiliary" ? "middle" : button;
}

export function inputMouseButtonValue(button: InputMouseEvent["button"]): PointerButton {
  if (button === "none") return null;
  return button === "middle" ? "auxiliary" : button;
}

export function dispatchMouseFallback<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  command: CommandInvocation | null,
): InteractionResult<boolean> {
  if (command !== null) return success(false);
  return invokeInputSync("mouse", options.onMouse, event, options.onMouseAsync !== undefined);
}

export async function dispatchMouseFallbackAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  command: CommandInvocation | null,
): Promise<InteractionResult<boolean>> {
  if (command !== null) return Promise.resolve(success(false));
  return invokeInputAsync(
    "mouse",
    options.onMouseAsync ?? options.onMouse,
    event,
    options.lifecycle,
  );
}

export function completeMouseReceipt<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  prepared: PreparedMouseEvent,
  command: CommandInvocation | null,
  mouseHandled: boolean,
): InteractionResult<Receipt> {
  const { event, outcome } = prepared;
  return options.receipt(
    event,
    outcome.activated ||
      command !== null ||
      mouseHandled ||
      (outcome.event?.event.defaultPrevented ?? false),
    outcome.targetId,
    command,
    outcome,
  );
}
