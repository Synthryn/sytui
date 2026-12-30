import { recordNativeRootProjectionInstallation } from "./render-publication-private.ts";
import { type EventDispatcher } from "../core/interaction-events.ts";
import { type FocusManager } from "../core/interaction-focus.ts";
import {
  type HitTester,
  type PointerOutcome,
  type PointerRouter,
} from "../core/interaction-pointer.ts";
import {
  type InteractionError,
  type InteractionResult,
  type PointerEventMetadata,
} from "../core/interaction-shared.ts";
import { overColumn } from "../core/pointer-column.ts";
import type {
  InputInteractionArtifactPreparation,
  InputInteractionArtifactSnapshot,
  InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import type { InputInteractionElementLifecycle } from "./interaction-element-lifecycle.ts";
import type { InputInteractionReceipt } from "./interaction-host.ts";
import {
  commitInteractionLifecyclePublication,
  finishDirectInteractionLifecycle,
  finishInteractionLifecycle,
} from "./interaction-host-lifecycle.ts";
import { dispatchMouseEvent, dispatchMouseEventAsync } from "./interaction-mouse-dispatch.ts";
import {
  dispatchPointerCancellation,
  dispatchPointerCancellationAsync,
} from "./interaction-mouse-capture.ts";
import {
  hoverOwnerFor,
  LEGACY_POINTER_ID,
  type MouseDispatchOptions,
} from "./interaction-mouse-model.ts";
import {
  cancelInteractionComposition,
  synchronizeInteractionRoute,
  synchronizeInteractionRouteAsync,
  type LifecycleContext,
} from "./interaction-lifecycle.ts";
import {
  cancelPointerBeforePublication,
  commitPointerArtifacts,
  replacePointerArtifacts,
  pointerPublicationRequiresCancellation,
} from "./interaction-pointer-publication.ts";
import type { InputInteractionPublicationState } from "./interaction-publication-state.ts";
import type { ActivePointerState } from "./interaction-pointer-state.ts";
import type { NativeDispatchScope } from "./interaction-native-dispatch.ts";
import type { InputMouseEvent } from "./input-types.ts";
import { isPointerTargetAllowed } from "./interaction-pointer-authorization.ts";
import {
  authorizedWheel,
  pointerTargetEnabled,
  type WheelAuthorization,
} from "./interaction-wheel.ts";
import { success, failure } from "../runtime/result.ts";

export interface InteractionHostOperationsOptions {
  readonly activePointer: () => ActivePointerState | null;
  readonly dispatcher: EventDispatcher;
  readonly elementLifecycle: InputInteractionElementLifecycle;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly isCurrentDispatch: (generation: number) => boolean;
  readonly lastPointerMetadata: () => PointerEventMetadata | null;
  readonly lifecycleContext: (generation?: number, scope?: NativeDispatchScope) => LifecycleContext;
  readonly mouseDispatchOptions: (
    generation?: number,
    scope?: NativeDispatchScope,
  ) => MouseDispatchOptions<InputInteractionReceipt>;
  readonly pointer: PointerRouter;
  readonly publication: InputInteractionPublicationState;
}

export class InputInteractionHostOperations {
  readonly #options: InteractionHostOperationsOptions;
  #pendingPointerCancellation: Promise<InteractionResult<PointerOutcome>> | null = null;

  constructor(options: InteractionHostOperationsOptions) {
    this.#options = options;
  }

  get pendingPointerCancellation(): Promise<InteractionResult<PointerOutcome>> | null {
    return this.#pendingPointerCancellation;
  }

  finishDispatch(
    result: InteractionResult<InputInteractionReceipt>,
    previousFocus: bigint | null,
    previousHover: bigint | null,
    authorize?: () => InteractionResult<boolean>,
  ): InteractionResult<InputInteractionReceipt> {
    return finishInteractionLifecycle(
      this.#options.elementLifecycle,
      this.#options.focus,
      this.#options.pointer,
      result,
      previousFocus,
      previousHover,
      authorize,
    );
  }

  capturePointer(targetId: bigint): InteractionResult<boolean> {
    return this.#options.pointer.capture(
      this.#options.activePointer()?.pointerId ?? LEGACY_POINTER_ID,
      targetId,
    );
  }

  releasePointerCapture(): InteractionResult<boolean> {
    return this.#options.pointer.releaseCapture(
      this.#options.activePointer()?.pointerId ?? LEGACY_POINTER_ID,
    );
  }

  /** `keepReachablePress` leaves a press alone while its target stays reachable. */
  focusNode(
    nodeId: bigint | null,
    scope?: NativeDispatchScope,
    keepReachablePress = false,
  ): InteractionResult<bigint | null> {
    const authorize = scope?.validate;
    const previousFocus = this.#options.focus.state.focusedNodeId;
    const previousHover = this.#hoverOwner();
    if (nodeId !== null) {
      const target = this.#options.dispatcher.getTarget(nodeId);
      if (target === undefined || !target.visible || !target.focusable || target.disabled) {
        return failure(
          Object.freeze({
            code: "interaction-focus-invalid" as const,
            operation: "interaction.focus.set",
            expected: Object.freeze(["a visible, enabled, focusable target"]),
            received: Object.freeze([nodeId.toString(10)]),
            remedy: "publish current focusable target evidence before changing focus",
            severity: "error" as const,
            redacted: true as const,
          }),
        );
      }
    }
    const beforeComposition = authorize?.();
    if (beforeComposition !== undefined && !beforeComposition.ok) return beforeComposition;
    const composition = cancelInteractionComposition(
      this.#options.lifecycleContext(undefined, scope),
    );
    if (!composition.ok) return failure(composition.error);
    const beforeCancellation = authorize?.();
    if (beforeCancellation !== undefined && !beforeCancellation.ok) return beforeCancellation;
    if (!(keepReachablePress && this.#pressIsReachable())) {
      const cancelled = this.cancelPointer(
        scope === undefined ? undefined : this.#options.mouseDispatchOptions(undefined, scope),
      );
      if (!cancelled.ok) return failure(cancelled.error);
    }
    const beforeFocus = authorize?.();
    if (beforeFocus !== undefined && !beforeFocus.ok) return beforeFocus;
    const focused =
      nodeId === null ? this.#options.focus.release() : this.#options.focus.focus(nodeId);
    if (!focused.ok) return focused;
    const lifecycle = finishDirectInteractionLifecycle(
      this.#options.elementLifecycle,
      this.#options.focus,
      this.#options.pointer,
      previousFocus,
      previousHover,
      authorize,
    );
    return lifecycle.ok ? focused : failure(lifecycle.error);
  }

  /** Like `element.focus()` in a mousedown handler: it does not cancel a click whose target is still reachable. */
  #pressIsReachable(): boolean {
    const active = this.#options.activePointer();
    return (
      active !== null &&
      isPointerTargetAllowed(
        this.#options.focus,
        this.#options.dispatcher,
        active.targetId,
        active.ownerId,
      )
    );
  }

  cancelPointer(
    options?: MouseDispatchOptions<InputInteractionReceipt>,
  ): InteractionResult<PointerOutcome> {
    return dispatchPointerCancellation(
      options ?? this.#options.mouseDispatchOptions(),
      this.#options.lastPointerMetadata(),
    );
  }

  async cancelPointerAsync(
    dispatchGeneration: number,
    options?: MouseDispatchOptions<InputInteractionReceipt>,
  ): Promise<InteractionResult<PointerOutcome>> {
    if (!this.#options.isCurrentDispatch(dispatchGeneration) || options?.isCurrent?.() === false) {
      return success(emptyPointerOutcome());
    }
    if (this.#pendingPointerCancellation !== null) {
      return dispatchPointerCancellationAsync(
        options ?? this.#options.mouseDispatchOptions(dispatchGeneration),
        this.#options.lastPointerMetadata(),
      );
    }
    const operation = dispatchPointerCancellationAsync(
      options ?? this.#options.mouseDispatchOptions(dispatchGeneration),
      this.#options.lastPointerMetadata(),
    );
    this.#pendingPointerCancellation = operation;
    return operation.finally(() => (this.#pendingPointerCancellation = null));
  }

  synchronizeRoute(routeGeneration: string): InteractionResult<boolean> {
    return synchronizeInteractionRoute(this.#options.lifecycleContext(), routeGeneration);
  }

  synchronizeRouteAsync(
    routeGeneration: string,
    dispatchGeneration: number,
    context?: LifecycleContext,
  ): Promise<InteractionResult<boolean>> {
    return synchronizeInteractionRouteAsync(
      context ?? this.#options.lifecycleContext(dispatchGeneration),
      routeGeneration,
    );
  }

  replaceArtifacts(
    artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
    const previousArtifacts = this.#options.publication.artifacts;
    const previousFocusState = this.#options.focus.state;
    const previousFocus = previousFocusState.focusedNodeId;
    const previousHover = this.#hoverOwner();
    const result = replacePointerArtifacts(this.#options.publication, artifacts, (next) =>
      this.cancelPointerBeforePublication(next),
    );
    if (!result.ok) return result;
    const published = this.#options.publication.artifacts;
    if (published === null) return success(true);
    recordNativeRootProjectionInstallation(
      artifacts,
      previousArtifacts,
      published,
      this.#options.focus,
      previousFocusState,
      () => this.#options.publication.artifacts,
    );
    return commitInteractionLifecyclePublication(
      this.#options.elementLifecycle,
      this.#options.focus,
      this.#options.pointer,
      previousFocus,
      previousHover,
      published.lifecycleTargets ?? [],
    );
  }

  async cancelPreparedPointer(
    preparation: InputInteractionArtifactPreparation,
    generation: number,
  ): Promise<InteractionResult<boolean>> {
    const checked = this.#options.publication.checkArtifactPreparation(preparation);
    if (!checked.ok) return checked;
    const pending = this.#pendingPointerCancellation;
    if (pending !== null) {
      const settled = await pending;
      if (!settled.ok) return settled;
      const current = this.#options.publication.checkArtifactPreparation(preparation);
      return current.ok ? success(true) : current;
    }
    if (!this.requiresPointerCancellation(preparation)) return success(false);
    const cancelled = await this.cancelPointerAsync(generation);
    if (!cancelled.ok) return cancelled;
    const current = this.#options.publication.checkArtifactPreparation(preparation);
    return current.ok ? success(true) : current;
  }

  requiresPointerCancellation(preparation: InputInteractionArtifactPreparation): boolean {
    return pointerPublicationRequiresCancellation({
      activePointer: this.#options.activePointer(),
      artifacts: preparation.artifacts,
      dispatcher: this.#options.dispatcher,
      focus: this.#options.focus,
      hitTester: this.#options.hitTester,
      pointer: this.#options.pointer,
    });
  }

  commitArtifacts(
    preparation: InputInteractionArtifactPreparation,
    cancelPointer = true,
  ): InteractionResult<boolean> {
    const previousFocus = this.#options.focus.state.focusedNodeId;
    const previousHover = this.#hoverOwner();
    const result = cancelPointer
      ? commitPointerArtifacts(this.#options.publication, preparation, (artifacts) =>
          this.cancelPointerBeforePublication(artifacts),
        )
      : this.#options.publication.commitArtifacts(preparation);
    if (!result.ok) return result;
    return commitInteractionLifecyclePublication(
      this.#options.elementLifecycle,
      this.#options.focus,
      this.#options.pointer,
      previousFocus,
      previousHover,
      preparation.artifacts.lifecycleTargets ?? [],
    );
  }

  authorizeWheel(event: InputMouseEvent): WheelAuthorization | null {
    const hit = this.#options.hitTester.hitTest(overColumn(event), event.row);
    if (!hit.ok || hit.value === null) return null;
    return authorizedWheel(
      hit.value.targetId,
      hit.value.ownerId,
      isPointerTargetAllowed(
        this.#options.focus,
        this.#options.dispatcher,
        hit.value.targetId,
        hit.value.ownerId,
        this.#options.publication.artifacts ?? undefined,
      ),
      (nodeId) => pointerTargetEnabled(this.#options.dispatcher.getTarget(nodeId)),
    );
  }

  pointerTargetAllowed(targetId: bigint, ownerId: bigint): boolean {
    return isPointerTargetAllowed(
      this.#options.focus,
      this.#options.dispatcher,
      targetId,
      ownerId,
      this.#options.publication.artifacts ?? undefined,
    );
  }

  private cancelPointerBeforePublication(
    artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
    return cancelPointerBeforePublication({
      activePointer: this.#options.activePointer(),
      artifacts,
      cancel: () => this.cancelPointer(),
      dispatcher: this.#options.dispatcher,
      focus: this.#options.focus,
      hitTester: this.#options.hitTester,
      pointer: this.#options.pointer,
    });
  }

  dispatchMouse(
    event: InputMouseEvent,
    wheelDelta: number = event.delta,
    wheelDeltaColumn: number = event.deltaColumn ?? 0,
    previousFocus: bigint | null = this.#options.focus.state.focusedNodeId,
    previousHover: bigint | null = this.#hoverOwner(),
  ): InteractionResult<InputInteractionReceipt> {
    const result = dispatchMouseEvent(
      this.#options.mouseDispatchOptions(),
      event,
      wheelDelta,
      wheelDeltaColumn,
    );
    return finishInteractionLifecycle(
      this.#options.elementLifecycle,
      this.#options.focus,
      this.#options.pointer,
      result,
      previousFocus,
      previousHover,
    );
  }

  async dispatchMouseAsync(
    event: InputMouseEvent,
    dispatchGeneration: number,
    wheelDelta: number = event.delta,
    wheelDeltaColumn: number = event.deltaColumn ?? 0,
    previousFocus: bigint | null = this.#options.focus.state.focusedNodeId,
    previousHover: bigint | null = this.#hoverOwner(),
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const result = await dispatchMouseEventAsync(
      this.#options.mouseDispatchOptions(dispatchGeneration),
      event,
      wheelDelta,
      wheelDeltaColumn,
    );
    return finishInteractionLifecycle(
      this.#options.elementLifecycle,
      this.#options.focus,
      this.#options.pointer,
      result,
      previousFocus,
      previousHover,
    );
  }

  #hoverOwner(): bigint | null {
    return hoverOwnerFor(this.#options.pointer);
  }
}

function emptyPointerOutcome(): PointerOutcome {
  return Object.freeze({
    activated: false,
    cancelled: false,
    captured: false,
    event: null,
    ownerId: null,
    targetId: null,
  });
}

export function publicationAdmissionError(received: string): InteractionError {
  return Object.freeze({
    code: "interaction-event-failed",
    operation: "interaction.publication",
    expected: Object.freeze(["an open interaction host outside render finalization"]),
    received: Object.freeze([received]),
    remedy: "finish the owning render before admitting input; recreate a quarantined host",
    severity: "error",
    redacted: true,
  });
}
