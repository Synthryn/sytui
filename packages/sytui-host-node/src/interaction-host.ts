import {
  createNativeDispatchScope,
  NativeDispatchAuthorityError,
  nativeDispatchGuard,
  nativeDispatchPreparation,
  type NativeDispatchScope,
} from "./interaction-native-dispatch.ts";
import {
  CompositeKeyRouter,
  KeyboardRouter,
  PointerRouter,
  type CommandRegistry,
  type CommandInvocation,
  type CompositeKeyRouterOptions,
  type CompositeKeyInspection,
  type EventDispatcher,
  type FocusManager,
  type HitTester,
  type InteractionResult,
  type KeyboardOutcome,
  type PointerEventMetadata,
  type PointerOutcome,
} from "@sytui/core";
import type {
  InputFocusEvent,
  InputKeyEvent,
  InputMouseEvent,
  InputParserEvent,
  InputPasteEvent,
  InputResizeEvent,
  InputSignalEvent,
  InputTextEvent,
} from "./index.ts";
import {
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import {
  type InputInteractionCallbackContext,
  type InputInteractionAsyncHandler,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";
import type { InputInteractionPublicationLease } from "./interaction-lease.ts";
import { type InputInteractionRegistries } from "./interaction-publication.ts";
import { InputInteractionPublicationState } from "./interaction-publication-state.ts";
import { type ActivePointerState } from "./interaction-pointer-state.ts";
import { createInteractionReceipt, failure } from "./interaction-dispatch-support.ts";
import { ASYNC_INTERACTION_ABORTED, type LifecycleContext } from "./interaction-lifecycle.ts";
import {
  createAsyncInteractionDispatchQueue,
  type AsyncInteractionDispatchQueue,
} from "./interaction-dispatch-queue.ts";
import { InputInteractionElementLifecycle } from "./interaction-element-lifecycle.ts";
import { InputInteractionHostOperations } from "./interaction-host-operations.ts";
import {
  createInteractionHostLifecycleContext,
  type InteractionHostLifecycleContextOptions,
} from "./interaction-host-lifecycle.ts";
import {
  createHostMouseDispatchOptions,
  dispatchHostFocusAsync,
  dispatchHostKey,
  dispatchHostKeyAsync,
  dispatchHostMouse,
  dispatchHostMouseAsync,
  dispatchHostMouseEventAsync,
  type InteractionHostRoutingOptions,
} from "./interaction-host-routing.ts";
import {
  dispatchHostBatch,
  dispatchHostBatchAsync,
  dispatchHostEvent,
  dispatchHostEventAsync,
  type InteractionHostDispatchContext,
} from "./interaction-host-dispatch.ts";
import {
  CLOSED_DISPATCH_ERROR,
  SYNCHRONOUS_DISPATCH_BUSY_ERROR,
  ignoredInteractionReceipt,
  isCurrentInteractionDispatch,
} from "./interaction-host-validation.ts";
import {
  nativeCaptureEligible,
  nativeHitTestFor,
  resolveNativeHitTest,
  type ValidatedNativeHitTest,
} from "./interaction-native-hit-test.ts";
export type {
  InputInteractionArtifactLimits,
  InputInteractionArtifactPreparation,
  InputInteractionArtifactSource,
  InputInteractionArtifactSnapshot,
  InputInteractionArtifacts,
  InputInteractionCommandTarget,
  InputInteractionLifecycleMetadata,
  InputInteractionLifecycleTarget,
  InputInteractionParent,
} from "./interaction-artifacts.ts";
export type { InputInteractionPublicationLease } from "./interaction-lease.ts";

export type InputInteractionRoute =
  | "focus"
  | "ignored"
  | "keyboard"
  | "paste"
  | "pointer"
  | "resize"
  | "text";
export interface InputInteractionViewport {
  readonly columns: number;
  readonly rows: number;
}
export interface InputInteractionHostSnapshot {
  /** The focus manager's committed target after the latest dispatched input. */
  readonly focusedNodeId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
  /** Bounded prefix progress and overlap metadata for keyboard help surfaces. */
  readonly compositeKey?: CompositeKeyInspection | null;
}

export type InputInteractionHandlerResult = boolean | void;

export type InputInteractionKeyHandler = (event: InputKeyEvent) => InputInteractionHandlerResult;

export type InputInteractionAsyncKeyHandler = InputInteractionAsyncHandler<InputKeyEvent>;

export type InputInteractionTextHandler = (event: InputTextEvent) => InputInteractionHandlerResult;

export type InputInteractionAsyncTextHandler = InputInteractionAsyncHandler<InputTextEvent>;

export type InputInteractionCompositionHandler = (
  event: InputTextEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncCompositionHandler = InputInteractionAsyncHandler<InputTextEvent>;

export type InputInteractionSignalHandler = (event: InputSignalEvent) => void;
export type InputInteractionAsyncSignalHandler = InputInteractionAsyncHandler<
  InputSignalEvent,
  void
>;

export type InputInteractionMouseHandler = (
  event: InputMouseEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncMouseHandler = InputInteractionAsyncHandler<InputMouseEvent>;

export type InputInteractionPasteHandler = (
  event: InputPasteEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncPasteHandler = InputInteractionAsyncHandler<InputPasteEvent>;

export interface InputInteractionHostOptions {
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly onCommand?: (invocation: CommandInvocation) => undefined;
  readonly onCommandAsync?: (
    invocation: CommandInvocation,
    context?: InputInteractionCallbackContext,
  ) => void | Promise<void>;
  readonly onKey?: InputInteractionKeyHandler;
  readonly onKeyAsync?: InputInteractionAsyncKeyHandler;
  /** Fallback mouse handler used when no semantic pointer command matches. */
  readonly onMouse?: InputInteractionMouseHandler;
  readonly onMouseAsync?: InputInteractionAsyncMouseHandler;
  /** Renderer-owned continuation for an active primary-pointer selection. */
  readonly onPointerContinuation?: InputInteractionMouseHandler;
  readonly onPaste?: InputInteractionPasteHandler;
  readonly onPasteAsync?: InputInteractionAsyncPasteHandler;
  readonly onResize?: (event: InputResizeEvent) => void;
  readonly onComposition?: InputInteractionCompositionHandler;
  readonly onCompositionAsync?: InputInteractionAsyncCompositionHandler;
  readonly onFocus?: (event: InputFocusEvent) => void;
  readonly onFocusAsync?: (
    event: InputFocusEvent,
    context?: InputInteractionCallbackContext,
  ) => void | Promise<void>;
  readonly onSignal?: (event: InputSignalEvent) => void;
  readonly onSignalAsync?: InputInteractionAsyncSignalHandler;
  readonly onText?: InputInteractionTextHandler;
  readonly onTextAsync?: InputInteractionAsyncTextHandler;
  /** Called when retained element metadata reports a state change. */
  readonly onLifecycleInvalidate?: () => void;
  /** Optional lifecycle bridge for callback cancellation and teardown joins. */
  readonly lifecycle?: InputInteractionLifecycle;
  readonly compositeKeyRouterOptions?: Pick<CompositeKeyRouterOptions, "now" | "timeoutMs">;
}

export interface InputInteractionReceipt {
  readonly command: CommandInvocation | null;
  readonly event: InputParserEvent;
  readonly handled: boolean;
  readonly keyboard: KeyboardOutcome | null;
  readonly pointer: PointerOutcome | null;
  readonly route: InputInteractionRoute;
  readonly targetId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
}

export type InputInteractionCommandHandler = (invocation: CommandInvocation) => undefined;

export type InputInteractionAsyncCommandHandler = (
  invocation: CommandInvocation,
  context?: InputInteractionCallbackContext,
) => void | Promise<void>;

export class InputInteractionHost {
  readonly #commands: CommandRegistry;
  readonly #dispatcher: EventDispatcher;
  readonly #focus: FocusManager;
  readonly #hitTester: HitTester;
  readonly #keyboard: KeyboardRouter;
  readonly #onCommand: InputInteractionCommandHandler | undefined;
  readonly #onCommandAsync: InputInteractionAsyncCommandHandler | undefined;
  readonly #onKey: InputInteractionKeyHandler | undefined;
  readonly #onKeyAsync: InputInteractionAsyncKeyHandler | undefined;
  readonly #onMouse: InputInteractionMouseHandler | undefined;
  readonly #onMouseAsync: InputInteractionAsyncMouseHandler | undefined;
  readonly #onPointerContinuation: InputInteractionMouseHandler | undefined;
  readonly #onPaste: InputInteractionPasteHandler | undefined;
  readonly #onPasteAsync: InputInteractionAsyncPasteHandler | undefined;
  readonly #onResize: ((event: InputResizeEvent) => void) | undefined;
  readonly #onComposition: InputInteractionCompositionHandler | undefined;
  readonly #onCompositionAsync: InputInteractionAsyncCompositionHandler | undefined;
  readonly #onFocus: ((event: InputFocusEvent) => void) | undefined;
  readonly #onFocusAsync: ((event: InputFocusEvent) => void | Promise<void>) | undefined;
  readonly #onSignal: ((event: InputSignalEvent) => void) | undefined;
  readonly #onSignalAsync: ((event: InputSignalEvent) => void | Promise<void>) | undefined;
  readonly #onText: InputInteractionTextHandler | undefined;
  readonly #onTextAsync: InputInteractionAsyncTextHandler | undefined;
  readonly #lifecycle: InputInteractionLifecycle;
  readonly #elementLifecycle: InputInteractionElementLifecycle;
  readonly #dispatchAbort = new AbortController();
  readonly #dispatchQueue: AsyncInteractionDispatchQueue;
  readonly #operations: InputInteractionHostOperations;
  readonly #pointer: PointerRouter;
  readonly #publication: InputInteractionPublicationState;
  #terminalFocused = true;
  #viewport: InputInteractionViewport | null = null;
  #routeGeneration: string | null = null;
  #activePointer: ActivePointerState | null = null;
  #compositionActive = false;
  #lastPointerMetadata: PointerEventMetadata | null = null;
  #nativeHitTest: ValidatedNativeHitTest | null | undefined;
  #closeOperation: Promise<void> | null = null;
  #dispatchGeneration = 0;
  /**
   * Async handlers can yield while they still own host state. Queue complete
   * dispatches so a later route, focus, composition, or pointer event cannot
   * commit through that await and invalidate the earlier receipt.
   */
  readonly #receipt = createInteractionReceipt(() => ({
    terminalFocused: this.#terminalFocused,
    viewport: this.#viewport,
  }));

  private lifecycleContext(
    dispatchGeneration = this.#dispatchGeneration,
    scope?: NativeDispatchScope,
  ): LifecycleContext {
    const options: InteractionHostLifecycleContextOptions = {
      keyboard: this.#keyboard,
      focus: this.#focus,
      artifactSnapshot: this.#publication.artifacts,
      onCommand: this.#onCommand,
      onCommandAsync: this.#onCommandAsync,
      onKey: this.#onKey,
      onKeyAsync: this.#onKeyAsync,
      onComposition: this.#onComposition,
      onCompositionAsync: this.#onCompositionAsync,
      onFocus: this.#onFocus,
      onFocusAsync: this.#onFocusAsync,
      onSignal: this.#onSignal,
      onSignalAsync: this.#onSignalAsync,
      onResize: this.#onResize,
      onText: this.#onText,
      onTextAsync: this.#onTextAsync,
      lifecycle: scope?.lifecycle ?? this.#lifecycle,
      authorizeCallbacks: scope?.validate,
      cancelPointer: () =>
        this.#operations.cancelPointer(
          scope === undefined
            ? undefined
            : createHostMouseDispatchOptions(this.routingOptions(scope), dispatchGeneration),
        ),
      cancelPointerAsync: () =>
        this.#operations.cancelPointerAsync(
          dispatchGeneration,
          scope === undefined
            ? undefined
            : createHostMouseDispatchOptions(this.routingOptions(scope), dispatchGeneration),
        ),
      dispatchKey: (event) => dispatchHostKey(this.routingOptions(scope), event),
      dispatchKeyAsync: (event) =>
        dispatchHostKeyAsync(this.routingOptions(scope), event, dispatchGeneration),
      receipt: this.#receipt,
      setTerminalFocused: (focused) => {
        this.#terminalFocused = focused;
      },
      setViewport: (viewport) => {
        this.#viewport = viewport;
      },
      compositionActive: () => this.#compositionActive,
      setCompositionActive: (active: boolean) => {
        this.#compositionActive = active;
      },
      routeGeneration: () => this.#routeGeneration,
      setRouteGeneration: (generation: string) => {
        this.#routeGeneration = generation;
      },
      isCurrent: (generation: number) => this.isCurrentDispatch(generation),
    };
    return createInteractionHostLifecycleContext(options, dispatchGeneration);
  }

  constructor(options: InputInteractionHostOptions) {
    this.#commands = options.commands;
    this.#dispatcher = options.dispatcher;
    this.#focus = options.focus;
    this.#hitTester = options.hitTester;
    this.#keyboard = new KeyboardRouter(
      options.commands,
      options.dispatcher,
      new CompositeKeyRouter({ allowOverlapping: true, ...options.compositeKeyRouterOptions }),
    );
    this.#onCommand = options.onCommand;
    this.#onCommandAsync = options.onCommandAsync;
    this.#onKey = options.onKey;
    this.#onKeyAsync = options.onKeyAsync;
    this.#onMouse = options.onMouse;
    this.#onMouseAsync = options.onMouseAsync;
    this.#onPointerContinuation = options.onPointerContinuation;
    this.#onPaste = options.onPaste;
    this.#onPasteAsync = options.onPasteAsync;
    this.#onResize = options.onResize;
    this.#onComposition = options.onComposition;
    this.#onCompositionAsync = options.onCompositionAsync;
    this.#onFocus = options.onFocus;
    this.#onFocusAsync = options.onFocusAsync;
    this.#onSignal = options.onSignal;
    this.#onSignalAsync = options.onSignalAsync;
    this.#onText = options.onText;
    this.#onTextAsync = options.onTextAsync;
    this.#elementLifecycle = new InputInteractionElementLifecycle(options.onLifecycleInvalidate);
    this.#dispatchQueue = createAsyncInteractionDispatchQueue(this.#dispatchAbort.signal);
    const inheritedLifecycle = options.lifecycle;
    this.#lifecycle = inheritedLifecycle ?? {
      signal: this.#dispatchAbort.signal,
      beginCallback: () => () => undefined,
    };
    const relayAbort = (): void => {
      if (!this.#dispatchAbort.signal.aborted) this.#dispatchAbort.abort();
      void this.cancelPendingDispatches();
    };
    if (inheritedLifecycle !== undefined) {
      if (inheritedLifecycle.signal.aborted) relayAbort();
      else inheritedLifecycle.signal.addEventListener("abort", relayAbort, { once: true });
    }
    this.#pointer = new PointerRouter(options.hitTester, options.dispatcher, {
      isTargetAllowed: (targetId, ownerId) =>
        this.#operations.pointerTargetAllowed(targetId, ownerId),
      resolveHitTest: (input) => resolveNativeHitTest(this.#nativeHitTest, input),
      isCaptureEligible: (targetId) => nativeCaptureEligible(this.#nativeHitTest, targetId),
    });
    const artifactLimits = Object.freeze({
      maxBindings: options.commands.limits.maxBindings,
      maxCommands: options.commands.limits.maxCommands,
      maxRegions: options.hitTester.limits.maxRegions,
      maxScopes: options.focus.limits.maxScopes,
      maxTargets: options.dispatcher.limits.maxTargets,
      rootScopeId: options.focus.limits.rootScopeId,
    });
    const registries: InputInteractionRegistries = {
      commands: this.#commands,
      dispatcher: this.#dispatcher,
      focus: this.#focus,
      hitTester: this.#hitTester,
    };
    this.#publication = new InputInteractionPublicationState(registries, artifactLimits);
    this.#operations = new InputInteractionHostOperations({
      activePointer: () => this.#activePointer,
      dispatcher: this.#dispatcher,
      elementLifecycle: this.#elementLifecycle,
      focus: this.#focus,
      hitTester: this.#hitTester,
      isCurrentDispatch: (generation) => this.isCurrentDispatch(generation),
      lastPointerMetadata: () => this.#lastPointerMetadata,
      lifecycleContext: (generation, scope) => this.lifecycleContext(generation, scope),
      mouseDispatchOptions: (generation, scope) =>
        createHostMouseDispatchOptions(
          this.routingOptions(scope),
          generation ?? this.#dispatchGeneration,
        ),
      pointer: this.#pointer,
      publication: this.#publication,
    });
  }

  private routingOptions(scope?: NativeDispatchScope): InteractionHostRoutingOptions {
    return {
      activePointer: () => this.#activePointer,
      commands: this.#commands,
      dispatcher: this.#dispatcher,
      focus: this.#focus,
      hitTester: this.#hitTester,
      lifecycle: scope?.lifecycle ?? this.#lifecycle,
      lifecycleContext: (generation) => this.lifecycleContext(generation, scope),
      onCommand: this.#onCommand,
      onCommandAsync: this.#onCommandAsync,
      onMouse: this.#onMouse,
      onMouseAsync: this.#onMouseAsync,
      onPointerContinuation: this.#onPointerContinuation,
      operations: this.#operations,
      pointer: this.#pointer,
      pointerTargetAllowed: (targetId, ownerId) =>
        this.#operations.pointerTargetAllowed(targetId, ownerId),
      receipt: (event, handled, targetId, command, pointer) =>
        this.#receipt(event, "pointer", handled, targetId, command, null, pointer),
      setActivePointer: (activePointer) => {
        this.#activePointer = activePointer;
      },
      setPointerMetadata: (pointer) => {
        this.#lastPointerMetadata = pointer;
      },
      isCurrent: (generation) => this.isCurrentDispatch(generation, scope),
    };
  }

  private dispatchContext(
    scope?: NativeDispatchScope,
    effectScope: NativeDispatchScope | undefined = scope,
  ): InteractionHostDispatchContext {
    const routing = this.routingOptions(effectScope);
    return {
      dispatchQueue: this.#dispatchQueue,
      nativeScope: scope,
      authorizeCallbacks: effectScope?.validate,
      focusNativeTarget: (nodeId) => this.#operations.focusNode(nodeId, effectScope),
      synchronizeRouteAsync: (routeGeneration, generation) =>
        this.#operations.synchronizeRouteAsync(
          routeGeneration,
          generation,
          this.lifecycleContext(generation, effectScope),
        ),
      dispatchGenerationCurrent: (generation) => this.isCurrentDispatch(generation),
      focus: this.#focus,
      lifecycle: effectScope?.lifecycle ?? this.#lifecycle,
      lifecycleContext: (generation) => this.lifecycleContext(generation, effectScope),
      onMouse: this.#onMouse,
      onMouseAsync: this.#onMouseAsync,
      onPaste: this.#onPaste,
      onPasteAsync: this.#onPasteAsync,
      onPointerContinuation: this.#onPointerContinuation,
      operations: this.#operations,
      pointer: this.#pointer,
      receipt: this.#receipt,
      nativeHitTest: {
        get: () => this.#nativeHitTest,
        set: (value) => {
          this.#nativeHitTest = value;
        },
      },
      prepareNativeHitTest: (event) => nativeHitTestFor(event),
      dispatchKey: (event) => dispatchHostKey(routing, event),
      dispatchKeyAsync: (event, generation) => dispatchHostKeyAsync(routing, event, generation),
      dispatchMouse: (event, delta, deltaColumn, previousFocus, previousHover) =>
        dispatchHostMouse(routing, event, delta, deltaColumn, previousFocus, previousHover),
      dispatchMouseAsync: (event, generation, delta, deltaColumn) =>
        dispatchHostMouseAsync(routing, event, generation, delta, deltaColumn),
      dispatchMouseEventAsync: (event, generation, delta, deltaColumn) =>
        dispatchHostMouseEventAsync(routing, event, generation, delta, deltaColumn),
      dispatchFocusAsync: (event, generation) => dispatchHostFocusAsync(routing, event, generation),
      cancelPointer: () =>
        this.#operations.cancelPointer(
          effectScope === undefined
            ? undefined
            : createHostMouseDispatchOptions(routing, this.#dispatchGeneration),
        ),
      cancelPointerAsync: (generation) =>
        this.#operations.cancelPointerAsync(
          generation,
          effectScope === undefined
            ? undefined
            : createHostMouseDispatchOptions(routing, generation),
        ),
      finishDispatch: (result, previousFocus, previousHover) =>
        this.#operations.finishDispatch(
          result,
          previousFocus,
          previousHover,
          effectScope?.validate,
        ),
    };
  }

  private dispatchEffectScope(
    scope: NativeDispatchScope | undefined,
    dispatchGeneration: number,
  ): NativeDispatchScope | undefined {
    if (scope === undefined) return undefined;
    const validate = (): InteractionResult<boolean> => {
      const admitted = scope.validate();
      if (!admitted.ok) return admitted;
      return this.#dispatchQueue.closed || !this.isCurrentDispatch(dispatchGeneration)
        ? failure(ASYNC_INTERACTION_ABORTED)
        : admitted;
    };
    const lifecycle = Object.freeze({
      signal: scope.lifecycle.signal,
      beginCallback: () => {
        const admitted = validate();
        if (!admitted.ok) throw new NativeDispatchAuthorityError(admitted.error);
        const release = scope.lifecycle.beginCallback();
        try {
          const current = validate();
          if (!current.ok) throw new NativeDispatchAuthorityError(current.error);
          return release;
        } catch (cause: unknown) {
          release();
          throw cause;
        }
      },
    });
    return Object.freeze({
      validate,
      failure: scope.failure,
      lifecycle,
      prepare: scope.prepare,
    });
  }

  get snapshot(): InputInteractionHostSnapshot {
    return Object.freeze({
      focusedNodeId: this.#focus.state.focusedNodeId,
      terminalFocused: this.#terminalFocused,
      viewport: this.#viewport,
      compositeKey: this.#keyboard.compositeInspection,
    });
  }

  /** The last complete renderer publication accepted by this host. */
  get artifacts(): InputInteractionArtifactSnapshot | null {
    return this.#publication.artifacts;
  }

  acquirePublicationLease(): InteractionResult<InputInteractionPublicationLease> {
    return this.#publication.acquirePublicationLease();
  }

  releasePublicationLease(lease: InputInteractionPublicationLease): InteractionResult<boolean> {
    return this.#publication.releasePublicationLease(lease);
  }

  /** Abort new input admission and settle queued dispatches before teardown. */
  close(): Promise<void> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#dispatchGeneration += 1;
    this.#dispatchAbort.abort();
    const failures = this.#elementLifecycle.dispose();
    const operation = this.#dispatchQueue.close().then(() => {
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "element lifecycle cleanup failed");
      return undefined;
    });
    this.#closeOperation = operation;
    return operation;
  }

  /** Dispose retained element hooks synchronously for deterministic renderers. */
  disposeElementLifecycle(): readonly unknown[] {
    return Object.freeze(this.#elementLifecycle.dispose());
  }

  /** Cancel queued input without retiring low-level registries. */
  cancelPendingDispatches(): Promise<void> {
    this.#dispatchGeneration += 1;
    return this.#dispatchQueue.cancelPending();
  }

  /** Validate and stage a complete artifact publication for the rendered frame. */
  prepareArtifacts(
    artifacts: InputInteractionArtifactSnapshot,
    lease?: InputInteractionPublicationLease,
  ): InteractionResult<InputInteractionArtifactPreparation> {
    return this.#publication.prepareArtifacts(artifacts, lease);
  }

  /**
   * Publish a preparation synchronously. Core registries validate and replace
   * their own candidates atomically; this boundary applies them without an
   * observable async gap and restores the previous publication if a registry
   * unexpectedly rejects after preparation.
   */
  commitArtifacts(preparation: InputInteractionArtifactPreparation): InteractionResult<boolean> {
    return this.#operations.commitArtifacts(preparation);
  }

  dispatch(event: InputParserEvent): InteractionResult<InputInteractionReceipt> {
    if (this.#dispatchQueue.closed || this.#lifecycle.signal.aborted) {
      return failure(CLOSED_DISPATCH_ERROR);
    }
    if (!this.#dispatchQueue.beginSynchronous(this.#lifecycle.signal.aborted))
      return failure(SYNCHRONOUS_DISPATCH_BUSY_ERROR);
    try {
      return dispatchHostEvent(this.dispatchContext(), event);
    } finally {
      this.#dispatchQueue.endSynchronous();
    }
  }

  async dispatchAsync(
    event: InputParserEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const dispatchGeneration = this.#dispatchGeneration;
    const guard = nativeDispatchGuard(event);
    const prepare = nativeDispatchPreparation(event);
    return this.#dispatchQueue.enqueue(
      () => {
        const scope = createNativeDispatchScope(this.#lifecycle, guard, prepare);
        return dispatchHostEventAsync(
          this.dispatchContext(scope, this.dispatchEffectScope(scope, dispatchGeneration)),
          event,
          dispatchGeneration,
        );
      },
      () => this.ignoredReceipt(event),
    );
  }

  dispatchBatch(
    events: readonly InputParserEvent[],
  ): readonly InteractionResult<InputInteractionReceipt>[] {
    if (!this.#dispatchQueue.beginSynchronous(this.#lifecycle.signal.aborted)) {
      const rejected = failure<InputInteractionReceipt>(SYNCHRONOUS_DISPATCH_BUSY_ERROR);
      return Object.freeze(events.map(() => rejected));
    }
    try {
      return dispatchHostBatch(this.dispatchContext(), events);
    } finally {
      this.#dispatchQueue.endSynchronous();
    }
  }

  async dispatchBatchAsync(
    events: readonly InputParserEvent[],
  ): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
    const dispatchGeneration = this.#dispatchGeneration;
    const queueGeneration = this.#dispatchQueue.generation;
    return this.#dispatchQueue.enqueue(
      () =>
        dispatchHostBatchAsync(this.dispatchContext(), events, queueGeneration, dispatchGeneration),
      () => Object.freeze(events.map((event) => this.ignoredReceipt(event))),
    );
  }

  private ignoredReceipt(event: InputParserEvent): InteractionResult<InputInteractionReceipt> {
    return ignoredInteractionReceipt(event, this.#receipt);
  }

  private isCurrentDispatch(dispatchGeneration: number, scope?: NativeDispatchScope): boolean {
    return (
      isCurrentInteractionDispatch(
        dispatchGeneration,
        this.#dispatchGeneration,
        this.#dispatchAbort.signal.aborted,
        this.#lifecycle.signal.aborted,
      ) &&
      (scope?.validate().ok ?? true)
    );
  }

  capturePointer(targetId: bigint): InteractionResult<boolean> {
    return this.#operations.capturePointer(targetId);
  }

  releasePointerCapture(): InteractionResult<boolean> {
    return this.#operations.releasePointerCapture();
  }

  /** Apply a host-owned focus transition supplied by native focus evidence. */
  focusNode(nodeId: bigint | null): InteractionResult<bigint | null> {
    return this.#operations.focusNode(nodeId);
  }

  cancelPointer(): InteractionResult<PointerOutcome> {
    return this.#operations.cancelPointer();
  }

  async cancelPointerAsync(
    dispatchGeneration = this.#dispatchGeneration,
  ): Promise<InteractionResult<PointerOutcome>> {
    return this.#operations.cancelPointerAsync(dispatchGeneration);
  }

  private synchronizeRoute(routeGeneration: string): InteractionResult<boolean> {
    return this.#operations.synchronizeRoute(routeGeneration);
  }

  private synchronizeRouteAsync(
    routeGeneration: string,
    dispatchGeneration = this.#dispatchGeneration,
  ): Promise<InteractionResult<boolean>> {
    return this.#operations.synchronizeRouteAsync(routeGeneration, dispatchGeneration);
  }

  replaceArtifacts(
    artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
    return this.#operations.replaceArtifacts(artifacts);
  }
}
