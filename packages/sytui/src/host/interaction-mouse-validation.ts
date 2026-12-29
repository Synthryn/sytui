import type { HitTestResult } from "../core/interaction-pointer.ts";
import type { InteractionError } from "../core/interaction-shared.ts";
import type { InputMouseEvent } from "./input-types.ts";
import {
  ACTIVE_POINTER_ERROR,
  hasActivePointerForRoute,
  type ActivePointerState,
} from "./interaction-pointer-state.ts";
import {
  isSinglePrimaryPointer,
  MULTI_CONTACT_POINTER_ERROR,
} from "./interaction-pointer-contract.ts";
import { pointerTargetEnabled } from "./interaction-wheel.ts";
import type { MouseDispatchOptions } from "./interaction-mouse-model.ts";

export type MouseEventValidation =
  | { readonly kind: "dispatch" }
  | { readonly kind: "hover" }
  | { readonly kind: "receipt" }
  | { readonly error: InteractionError; readonly kind: "error" };

export function validateMouseEvent(
  activePointer: ActivePointerState | null,
  event: InputMouseEvent,
  wheelDelta: number,
  wheelDeltaColumn: number,
): MouseEventValidation {
  if (!isSinglePrimaryPointer(event)) {
    return { error: MULTI_CONTACT_POINTER_ERROR, kind: "error" };
  }
  if (event.action === "press" && activePointer !== null) {
    // A second button of a held pointer is part of the same gesture, not a second contact.
    if (isChordedPress(activePointer, event)) return { kind: "receipt" };
    return { error: ACTIVE_POINTER_ERROR, kind: "error" };
  }
  if (isMismatchedActiveLifecycle(activePointer, event)) return { kind: "receipt" };
  if (isIgnoredMove(activePointer, event)) return { kind: "hover" };
  if (event.action === "wheel" && wheelDelta === 0 && wheelDeltaColumn === 0) {
    return { kind: "receipt" };
  }
  return { kind: "dispatch" };
}

/**
 * A motion report that names no held button, or a second press of the held one, while a press is
 * still open: the terminal never sent the release (Kitty before 0.34 drops one outside its window).
 * The press has ended.
 */
export function lostRelease(active: ActivePointerState | null, event: InputMouseEvent): boolean {
  return (
    active !== null &&
    // Terminal reports carry the device "unknown"; touch and pen contacts have their own lifecycle.
    active.device !== "touch" &&
    active.device !== "pen" &&
    active.device === (event.device ?? "mouse") &&
    ((event.action === "move" && event.button === "none") ||
      (event.action === "press" &&
        event.button === active.button &&
        (event.pointerId ?? 0) === active.pointerId))
  );
}

function isChordedPress(active: ActivePointerState, event: InputMouseEvent): boolean {
  return (
    active.button !== event.button &&
    hasActivePointerForRoute(active, { ...event, button: active.button })
  );
}

function isIgnoredMove(activePointer: ActivePointerState | null, event: InputMouseEvent): boolean {
  return event.action === "move" && !hasActivePointerForRoute(activePointer, event);
}

function isMismatchedActiveLifecycle(
  activePointer: ActivePointerState | null,
  event: InputMouseEvent,
): boolean {
  return (
    activePointer !== null &&
    (event.action === "move" || event.action === "release" || event.action === "cancel") &&
    !hasActivePointerForRoute(activePointer, event)
  );
}

export function hoverTarget<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  hit: HitTestResult | null,
): HitTestResult | null {
  if (hit === null) return null;
  if (!options.pointerTargetAllowed(hit.targetId, hit.ownerId)) return null;
  const target = options.dispatcher.getTarget(hit.targetId);
  const owner = options.dispatcher.getTarget(hit.ownerId);
  if (!pointerTargetEnabled(target) || !pointerTargetEnabled(owner)) return null;
  return hit;
}
