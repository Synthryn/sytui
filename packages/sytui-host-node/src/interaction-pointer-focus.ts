import { type EventDispatcher } from "@sytui/core";
import { pointerTargetEnabled } from "./interaction-wheel.ts";

/** Find the focusable surface that owns a pointer hit, including nested content. */
export function pointerFocusTarget(
  dispatcher: EventDispatcher,
  targetId: bigint,
  ownerId: bigint,
): bigint | null {
  let candidateId: bigint | null = targetId;
  let candidate = dispatcher.getTarget(candidateId);
  while (candidate !== undefined && candidateId !== null) {
    if (pointerTargetEnabled(candidate) && candidate.focusable) return candidateId;
    candidateId = candidate.parentId;
    candidate = candidateId === null ? undefined : dispatcher.getTarget(candidateId);
  }
  candidateId = ownerId;
  candidate = dispatcher.getTarget(candidateId);
  while (candidate !== undefined && candidateId !== null) {
    if (pointerTargetEnabled(candidate) && candidate.focusable) return candidateId;
    candidateId = candidate.parentId;
    candidate = candidateId === null ? undefined : dispatcher.getTarget(candidateId);
  }
  return null;
}
