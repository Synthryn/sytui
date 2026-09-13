import {
  type FocusManager,
  type InteractionError,
  type InteractionResult,
  type PointerRouter,
} from "@sytui/core";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import type { InputInteractionReceipt } from "./interaction-host.ts";
import { hoverOwnerFor } from "./interaction-mouse.ts";
import type { InputInteractionElementLifecycle } from "./interaction-element-lifecycle.ts";

export function finishInteractionLifecycle(
  lifecycle: InputInteractionElementLifecycle,
  focus: FocusManager,
  pointer: PointerRouter,
  result: InteractionResult<InputInteractionReceipt>,
  previousFocus: bigint | null,
  previousHover: bigint | null,
): InteractionResult<InputInteractionReceipt> {
  if (!result.ok) return result;
  const focusTransition = lifecycle.transitionFocus(previousFocus, focus.state.focusedNodeId);
  if (!focusTransition.ok) return failure(focusTransition.error);
  const pointerTransition = lifecycle.transitionPointer(previousHover, hoverOwnerFor(pointer));
  if (!pointerTransition.ok) return failure(pointerTransition.error);
  const lifecycleFailure = lifecycle.takeFailure();
  return lifecycleFailure === null ? result : failure(lifecycleFailure);
}

export function finishDirectInteractionLifecycle(
  lifecycle: InputInteractionElementLifecycle,
  focus: FocusManager,
  pointer: PointerRouter,
  previousFocus: bigint | null,
  previousHover: bigint | null,
): InteractionResult<boolean> {
  const focusTransition = lifecycle.transitionFocus(previousFocus, focus.state.focusedNodeId);
  if (!focusTransition.ok) return focusTransition;
  const pointerTransition = lifecycle.transitionPointer(previousHover, hoverOwnerFor(pointer));
  if (!pointerTransition.ok) return pointerTransition;
  const lifecycleFailure = lifecycle.takeFailure();
  return lifecycleFailure === null ? success(true) : failure(lifecycleFailure);
}

export function commitInteractionLifecyclePublication(
  lifecycle: InputInteractionElementLifecycle,
  focus: FocusManager,
  pointer: PointerRouter,
  previousFocus: bigint | null,
  previousHover: bigint | null,
  nextTargets: NonNullable<InputInteractionArtifactSnapshot["lifecycleTargets"]>,
): InteractionResult<boolean> {
  const nextFocus = focus.state.focusedNodeId;
  const nextHover = hoverOwnerFor(pointer);
  const failures: InteractionError[] = [];
  if (previousFocus !== nextFocus && previousFocus !== null) {
    const blurred = lifecycle.invoke(previousFocus, "onBlur");
    if (!blurred.ok) failures.push(blurred.error);
  }
  if (previousHover !== nextHover && previousHover !== null) {
    const left = lifecycle.invoke(previousHover, "onPointerLeave");
    if (!left.ok) failures.push(left.error);
  }
  const replaced = lifecycle.replace(nextTargets);
  if (!replaced.ok) return replaced;
  if (previousFocus !== nextFocus && nextFocus !== null) {
    const focused = lifecycle.invoke(nextFocus, "onFocus");
    if (!focused.ok) failures.push(focused.error);
  }
  if (previousHover !== nextHover && nextHover !== null) {
    const entered = lifecycle.invoke(nextHover, "onPointerEnter");
    if (!entered.ok) failures.push(entered.error);
  }
  const lifecycleFailure = lifecycle.takeFailure();
  if (failures.length > 0) return failure(failures[0]);
  return lifecycleFailure === null ? success(true) : failure(lifecycleFailure);
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
