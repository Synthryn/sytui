import { at } from "../runtime/indexed.ts";
import { type FocusManager } from "../core/interaction-focus.ts";
import { type InteractionError, type InteractionResult } from "../core/interaction-shared.ts";
import { type PointerRouter } from "../core/interaction-pointer.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import type { InputInteractionReceipt } from "./interaction-host.ts";
import { hoverOwnerFor } from "./interaction-mouse.ts";
import type { InputInteractionElementLifecycle } from "./interaction-element-lifecycle.ts";
import type { LifecycleContext } from "./interaction-lifecycle.ts";

export type InteractionHostLifecycleContextOptions = Omit<
  LifecycleContext,
  "compositionActive" | "routeGeneration" | "isCurrent"
> & {
  readonly compositionActive: () => boolean;
  readonly routeGeneration: () => string | null;
  readonly isCurrent: (dispatchGeneration: number) => boolean;
};

export function createInteractionHostLifecycleContext(
  options: InteractionHostLifecycleContextOptions,
  dispatchGeneration: number,
): LifecycleContext {
  return {
    ...options,
    compositionActive: options.compositionActive(),
    routeGeneration: options.routeGeneration(),
    isCurrent: () => options.isCurrent(dispatchGeneration),
  };
}

export function finishInteractionLifecycle(
  lifecycle: InputInteractionElementLifecycle,
  focus: FocusManager,
  pointer: PointerRouter,
  result: InteractionResult<InputInteractionReceipt>,
  previousFocus: bigint | null,
  previousHover: bigint | null,
  authorize?: () => InteractionResult<boolean>,
): InteractionResult<InputInteractionReceipt> {
  const focusTransition = lifecycle.transitionFocus(
    previousFocus,
    focus.state.focusedNodeId,
    authorize,
  );
  const pointerTransition = lifecycle.transitionPointer(
    previousHover,
    hoverOwnerFor(pointer),
    authorize,
  );
  if (!result.ok) return result;
  if (!focusTransition.ok) return failure(focusTransition.error);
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
  authorize?: () => InteractionResult<boolean>,
): InteractionResult<boolean> {
  const focusTransition = lifecycle.transitionFocus(
    previousFocus,
    focus.state.focusedNodeId,
    authorize,
  );
  if (!focusTransition.ok) return focusTransition;
  const pointerTransition = lifecycle.transitionPointer(
    previousHover,
    hoverOwnerFor(pointer),
    authorize,
  );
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
  if (failures.length > 0) return failure(at(failures, 0));
  return lifecycleFailure === null ? success(true) : failure(lifecycleFailure);
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
