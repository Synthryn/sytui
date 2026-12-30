import {
  admitInteractionInput,
  cancelInteractionPointer,
} from "../core/interaction-admission-private.ts";
import { type InteractionInput } from "../core/interaction-events.ts";
import { type InteractionResult } from "../core/interaction-shared.ts";
import { type PointerOutcome, type PointerRouter } from "../core/interaction-pointer.ts";
import type { InputMouseEvent, InputMouseButton, InputPointerDevice } from "./input-types.ts";

export interface ActivePointerState {
  readonly routeGeneration: string;
  readonly button: InputMouseButton;
  /** Host-assigned contact identity; legacy mouse events default to zero. */
  readonly pointerId: number;
  /** Physical source; legacy mouse events default to `mouse`. */
  readonly device: InputPointerDevice;
  readonly column: number;
  /** The column of the text under the pointer, where the terminal shows it elsewhere. */
  readonly textColumn?: number | undefined;
  readonly row: number;
  readonly targetId: bigint;
  readonly ownerId: bigint;
}

export const ACTIVE_POINTER_ERROR = Object.freeze({
  code: "interaction-pointer-invalid",
  operation: "interaction.pointer.press",
  expected: Object.freeze(["one active pointer contact at a time"]),
  received: Object.freeze(["a second pointer press while a contact is active"]),
  remedy: "release or cancel the active pointer before pressing another contact",
  severity: "error",
  redacted: true,
} as const);

function pointerDevice(event: InputMouseEvent): InputPointerDevice {
  return event.device ?? "mouse";
}

export function hasActivePointerForRoute(
  activePointer: ActivePointerState | null,
  event: InputMouseEvent,
): boolean {
  return (
    activePointer !== null &&
    activePointer.routeGeneration === event.routeGeneration &&
    activePointer.pointerId === (event.pointerId ?? 0) &&
    activePointer.device === pointerDevice(event) &&
    // A move names whichever held button the terminal picked, not the one that began the gesture.
    (activePointer.button === event.button || event.button === "none" || event.action === "move")
  );
}

export function dispatchPointerLifecycle(
  pointer: PointerRouter,
  input: Extract<InteractionInput, { readonly kind: "pointer" | "wheel" }>,
  authorize?: () => InteractionResult<boolean>,
): InteractionResult<PointerOutcome> {
  admitInteractionInput(input, authorize);
  if (input.kind === "wheel") return pointer.wheel(input);
  if (input.phase === "press") return pointer.press(input);
  if (input.phase === "release") return pointer.release(input);
  if (input.phase === "cancel")
    return cancelInteractionPointer(pointer, input.pointerId, authorize);
  return pointer.move(input);
}

export function nextActivePointerState(
  event: InputMouseEvent,
  outcome: PointerOutcome,
  activePointer: ActivePointerState | null,
): ActivePointerState | null {
  if (event.action === "press") {
    if (activePointer !== null) return activePointer;
    return outcome.targetId === null || outcome.ownerId === null
      ? null
      : Object.freeze({
          routeGeneration: event.routeGeneration,
          button: event.button,
          pointerId: event.pointerId ?? 0,
          device: pointerDevice(event),
          column: event.column,
          textColumn: event.textColumn,
          row: event.row,
          targetId: outcome.targetId,
          ownerId: outcome.ownerId,
        });
  }
  if (
    event.action === "move" &&
    activePointer !== null &&
    hasActivePointerForRoute(activePointer, event)
  ) {
    return Object.freeze({
      ...activePointer,
      column: event.column,
      textColumn: event.textColumn,
      row: event.row,
    });
  }
  if (event.action === "release" || event.action === "cancel") {
    return activePointer !== null && !hasActivePointerForRoute(activePointer, event)
      ? activePointer
      : null;
  }
  return activePointer;
}

export function needsPointerCommand(event: InputMouseEvent, outcome: PointerOutcome): boolean {
  return event.action === "wheel" || event.action === "move" || outcome.activated;
}
