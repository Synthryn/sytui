import { type EventDispatcher } from "../core/interaction-events.ts";
import { pointerTargetEnabled } from "./interaction-wheel.ts";

/** The focusable surface that owns a pointer hit; controls with `pointerFocus: false` are skipped. */
export function pointerFocusTarget(
  dispatcher: EventDispatcher,
  targetId: bigint,
  ownerId: bigint,
): bigint | null {
  for (const startId of [targetId, ownerId]) {
    let candidateId: bigint | null = startId;
    let candidate = dispatcher.getTarget(candidateId);
    while (candidate !== undefined && candidateId !== null) {
      if (
        pointerTargetEnabled(candidate) &&
        candidate.focusable &&
        candidate.pointerFocus !== false
      )
        return candidateId;
      candidateId = candidate.parentId;
      candidate = candidateId === null ? undefined : dispatcher.getTarget(candidateId);
    }
  }
  return null;
}

/**
 * Whether the press lands on a focusable control that opts out of pointer focus, so focus must stay
 * put. Only meaningful when `pointerFocusTarget` found nothing.
 */
export function pointerFocusDeclined(
  dispatcher: EventDispatcher,
  targetId: bigint,
  ownerId: bigint,
): boolean {
  for (const startId of [targetId, ownerId]) {
    let candidateId: bigint | null = startId;
    let candidate = dispatcher.getTarget(candidateId);
    while (candidate !== undefined && candidateId !== null) {
      if (
        pointerTargetEnabled(candidate) &&
        candidate.focusable &&
        candidate.pointerFocus === false
      )
        return true;
      candidateId = candidate.parentId;
      candidate = candidateId === null ? undefined : dispatcher.getTarget(candidateId);
    }
  }
  return false;
}

/** The pressed node followed by its published ancestors, nearest first. */
export function pointerAncestry(dispatcher: EventDispatcher, targetId: bigint): readonly bigint[] {
  const ancestry: bigint[] = [];
  let candidateId: bigint | null = targetId;
  while (candidateId !== null && !ancestry.includes(candidateId)) {
    ancestry.push(candidateId);
    candidateId = dispatcher.getTarget(candidateId)?.parentId ?? null;
  }
  return Object.freeze(ancestry);
}
