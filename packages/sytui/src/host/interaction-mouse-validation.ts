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

/** Keep malformed, duplicate, stale, and empty wheel input out of dispatch. */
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
    return { error: ACTIVE_POINTER_ERROR, kind: "error" };
  }
  if (isMismatchedActiveLifecycle(activePointer, event)) return { kind: "receipt" };
  if (isIgnoredMove(activePointer, event)) return { kind: "hover" };
  if (event.action === "wheel" && wheelDelta === 0 && wheelDeltaColumn === 0) {
    return { kind: "receipt" };
  }
  return { kind: "dispatch" };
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
