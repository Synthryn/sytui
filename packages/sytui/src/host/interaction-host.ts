import { fireAndReport } from "../runtime/promise-observation.ts";
import {
  getRenderPublicationControl,
  registerRenderPublicationControl,
} from "./render-publication-control.ts";
import {
  createNativeDispatchScope,
  NativeDispatchAuthorityError,
  nativeDispatchGuard,
  nativeDispatchPreparation,
  type NativeDispatchScope,
} from "./interaction-native-dispatch.ts";
import { CompositeKeyRouter } from "../core/interaction-composite.ts";
import { KeyboardRouter } from "../core/interaction-keyboard.ts";
import { PointerRouter, type HitTester, type PointerOutcome } from "../core/interaction-pointer.ts";
import { type CommandRegistry } from "../core/interaction-commands.ts";
import { type EventDispatcher } from "../core/interaction-events.ts";
import { type FocusManager } from "../core/interaction-focus.ts";
import {
  type InteractionResult,
  type InteractionError,
  type PointerEventMetadata,
} from "../core/interaction-shared.ts";
import type { InputEvent } from "./index.ts";
import {
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import {
  assertInteractionQueueWait,
  createInteractionFinalization,
  joinInteractionWork,
  bindInteractionCallbackSignal,
  trackInteractionWork,
  retainInteractionWorkFailure,
  requestInteractionClose,
  type InputInteractionReceipt,
} from "./interaction-handlers.ts";
import type * as Handlers from "./interaction-handlers.ts";
import type { InputInteractionPublicationLease } from "./interaction-lease.ts";
import { type InputInteractionRegistries } from "./interaction-publication.ts";
import { InputInteractionPublicationState } from "./interaction-publication-state.ts";
import { type ActivePointerState } from "./interaction-pointer-state.ts";
import { createInteractionReceipt } from "./interaction-dispatch-support.ts";
import { ASYNC_INTERACTION_ABORTED, type LifecycleContext } from "./interaction-lifecycle.ts";
import {
  createAsyncInteractionDispatchQueue,
  type AsyncInteractionDispatchQueue,
} from "./interaction-dispatch-queue.ts";
import { InputInteractionElementLifecycle } from "./interaction-element-lifecycle.ts";
import {
  InputInteractionHostOperations,
  publicationAdmissionError,
} from "./interaction-host-operations.ts";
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
import { failure } from "../runtime/result.ts";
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
export type {
  InputInteractionRoute,
  InputInteractionViewport,
  InputInteractionHostSnapshot,
  InputInteractionReceipt,
  InputInteractionCommandHandler,
  InputInteractionAsyncCommandHandler,
  InputInteractionHostOptions,
  InputInteractionHandlerResult,
  InputInteractionKeyHandler,
  InputInteractionAsyncKeyHandler,
  InputInteractionTextHandler,
  InputInteractionAsyncTextHandler,
  InputInteractionCompositionHandler,
  InputInteractionAsyncCompositionHandler,
  InputInteractionSignalHandler,
  InputInteractionAsyncSignalHandler,
  InputInteractionMouseHandler,
  InputInteractionAsyncMouseHandler,
  InputInteractionPasteHandler,
  InputInteractionAsyncPasteHandler,
} from "./interaction-handlers.ts";
export type { InputInteractionPublicationLease } from "./interaction-lease.ts";

export interface RenderPublicationAttempt {
  readonly attempt: object;
  readonly hostWriteTransactionId: string;
  readonly targetFrameId: string;
  readonly sessionGeneration: string | null;
  readonly sceneRevision: string | null;
  readonly viewport: Handlers.InputInteractionViewport | null;
  readonly sourceArtifacts: InputInteractionArtifactSnapshot | null;
}

type RenderPublicationListener = (attempt: RenderPublicationAttempt) => void;

export interface RenderPublicationControl {
  readonly callbackOwner: object;
  readonly admission: () => InteractionError | null;
  readonly finalization: () => Promise<void> | null;
  readonly trackWork: (operation: Promise<unknown>) => void;
  readonly joinDispatches: () => Promise<void>;
  readonly preparing: () => RenderPublicationAttempt | null;
  readonly prepare: (attempt: RenderPublicationAttempt, operation: () => void) => void;
  readonly subscribe: (listener: RenderPublicationListener) => () => void;
  /** Watches accepted publications without consuming them; the one consumer stays `subscribe`'s. */
  readonly observe: (listener: RenderPublicationListener) => () => void;
  readonly notifyAccepted: (attempt: RenderPublicationAttempt) => void;
  readonly setFinalizing: (value: boolean) => void;
  readonly quarantine: () => Promise<void>;
  readonly quarantineAccepted: (attempt: RenderPublicationAttempt) => boolean;
  readonly cancelPointer: (
    preparation: InputInteractionArtifactPreparation,
  ) => Promise<InteractionResult<boolean>>;
  readonly check: (preparation: InputInteractionArtifactPreparation) => InteractionResult<boolean>;
  readonly commit: (preparation: InputInteractionArtifactPreparation) => InteractionResult<boolean>;
}

function createRenderPublicationControl(
  host: InputInteractionHost,
  publication: InputInteractionPublicationState,
  operations: InputInteractionHostOperations,
  generation: () => number,
  dispatchAbort: AbortController,
  joinCallbacks: () => Promise<void>,
): RenderPublicationControl {
  let finalization: { readonly promise: Promise<void>; readonly resolve: () => void } | null = null;
  let poisoned = false;
  let preparing: RenderPublicationAttempt | null = null;
  let accepted: RenderPublicationAttempt | null = null;
  let subscriber: RenderPublicationListener | null = null;
  const observers = new Set<RenderPublicationListener>();
  let cancellation: Promise<void> | null = null;
  const dispatches = new Set<Promise<unknown>>();
  let queuedCancellation: Promise<void> | null = null;
  const poison = (): void => {
    poisoned = true;
    dispatchAbort.abort();
    if (queuedCancellation !== null) return;
    queuedCancellation = host.cancelPendingDispatches().catch((cause: unknown) => {
      retainInteractionWorkFailure(dispatchAbort.signal, cause);
      throw cause;
    });
    trackInteractionWork(dispatchAbort.signal, queuedCancellation);
  };
  const joinDispatches = async (): Promise<void> => {
    const pending = operations.pendingPointerCancellation;
    const results = await Promise.allSettled([
      ...dispatches,
      joinCallbacks(),
      ...(pending === null ? [] : [pending]),
    ]);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
    if (failures.length > 0)
      throw new AggregateError(failures, "interaction dispatch cleanup failed");
  };
  return {
    callbackOwner: dispatchAbort.signal,
    trackWork: (operation) => {
      dispatches.add(operation);
      const settled = (): boolean => dispatches.delete(operation);
      void operation.then(settled, settled);
    },
    joinDispatches,
    finalization: () => finalization?.promise ?? null,
    admission: () =>
      poisoned
        ? publicationAdmissionError("the interaction host is quarantined")
        : finalization !== null
          ? publicationAdmissionError("render publication is finalizing")
          : null,
    preparing: () => preparing,
    prepare: (attempt, operation) => {
      if (preparing !== null) throw new Error("render publication preparation is reentrant");
      preparing = attempt;
      try {
        operation();
      } finally {
        preparing = null;
      }
    },
    subscribe: (listener) => {
      if (subscriber !== null) throw new Error("render publication consumer already registered");
      subscriber = listener;
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        if (subscriber === listener) subscriber = null;
      };
    },
    observe: (listener) => {
      observers.add(listener);
      return () => void observers.delete(listener);
    },
    notifyAccepted: (attempt) => {
      accepted = attempt;
      subscriber?.(attempt);
      for (const observer of observers) observer(attempt);
    },
    setFinalizing: (value) => {
      if (value) {
        finalization ??= createInteractionFinalization();
      } else {
        finalization?.resolve();
        finalization = null;
      }
    },
    quarantine: () => {
      poison();
      return (cancellation ??= joinDispatches());
    },
    quarantineAccepted: (attempt) => {
      if (accepted === null || accepted !== attempt) return false;
      poison();
      return true;
    },
    cancelPointer: (preparation) => operations.cancelPreparedPointer(preparation, generation()),
    check: (preparation) => publication.checkArtifactPreparation(preparation),
    commit: (preparation) =>
      operations.requiresPointerCancellation(preparation)
        ? failure(
            publicationAdmissionError("pointer eligibility changed during the terminal write"),
          )
        : operations.commitArtifacts(preparation, false),
  };
}

export class InputInteractionHost {
  readonly #commands: CommandRegistry;
  readonly #dispatcher: EventDispatcher;
  readonly #focus: FocusManager;
  readonly #hitTester: HitTester;
  readonly #keyboard: KeyboardRouter;
  readonly #onCommand: Handlers.InputInteractionCommandHandler | undefined;
  readonly #onCommandAsync: Handlers.InputInteractionAsyncCommandHandler | undefined;
  readonly #onKey: Handlers.InputInteractionKeyHandler | undefined;
  readonly #onKeyAsync: Handlers.InputInteractionAsyncKeyHandler | undefined;
  readonly #onMouse: Handlers.InputInteractionMouseHandler | undefined;
  readonly #onMouseAsync: Handlers.InputInteractionAsyncMouseHandler | undefined;
  readonly #onPointerContinuation: Handlers.InputInteractionMouseHandler | undefined;
  readonly #onPaste: Handlers.InputInteractionPasteHandler | undefined;
  readonly #onPasteAsync: Handlers.InputInteractionAsyncPasteHandler | undefined;
  readonly #onResize: Handlers.InputInteractionHostOptions["onResize"];
  readonly #onComposition: Handlers.InputInteractionCompositionHandler | undefined;
  readonly #onCompositionAsync: Handlers.InputInteractionAsyncCompositionHandler | undefined;
  readonly #onFocus: Handlers.InputInteractionHostOptions["onFocus"];
  readonly #onFocusAsync: Handlers.InputInteractionHostOptions["onFocusAsync"];
  readonly #onSignal: Handlers.InputInteractionHostOptions["onSignal"];
  readonly #onSignalAsync: Handlers.InputInteractionHostOptions["onSignalAsync"];
  readonly #onText: Handlers.InputInteractionTextHandler | undefined;
  readonly #onTextAsync: Handlers.InputInteractionAsyncTextHandler | undefined;
  readonly #keyboardContext: Handlers.InputInteractionHostOptions["keyboardContext"];
  readonly #lifecycle: Handlers.InputInteractionLifecycle;
  readonly #elementLifecycle: InputInteractionElementLifecycle;
  readonly #dispatchAbort = new AbortController();
  readonly #dispatchQueue: AsyncInteractionDispatchQueue;
  readonly #operations: InputInteractionHostOperations;
  readonly #pointer: PointerRouter;
  readonly #publication: InputInteractionPublicationState;
  #terminalFocused = true;
  #viewport: Handlers.InputInteractionViewport | null = null;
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
      keyboardContext: this.#keyboardContext,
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

  constructor(options: Handlers.InputInteractionHostOptions) {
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
    this.#keyboardContext = options.keyboardContext;
    this.#elementLifecycle = new InputInteractionElementLifecycle(options.onLifecycleInvalidate);
    this.#dispatchQueue = createAsyncInteractionDispatchQueue(this.#dispatchAbort.signal);
    const inheritedLifecycle = options.lifecycle;
    this.#lifecycle = {
      signal: inheritedLifecycle?.signal ?? this.#dispatchAbort.signal,
      beginCallback: () => inheritedLifecycle?.beginCallback() ?? (() => undefined),
    };
    bindInteractionCallbackSignal(this.#lifecycle, this.#dispatchAbort.signal);
    const relayAbort = (): void => {
      if (!this.#dispatchAbort.signal.aborted) this.#dispatchAbort.abort();
      fireAndReport(this.cancelPendingDispatches(), (cause) =>
        retainInteractionWorkFailure(this.#dispatchAbort.signal, cause),
      );
    };
    const relayOptions = { once: true, signal: this.#dispatchAbort.signal };
    if (inheritedLifecycle?.signal.aborted === true) relayAbort();
    else inheritedLifecycle?.signal.addEventListener("abort", relayAbort, relayOptions);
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
      ...(options.defaultFocusTarget === undefined
        ? {}
        : { defaultFocusTarget: options.defaultFocusTarget }),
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
    registerRenderPublicationControl(
      this,
      createRenderPublicationControl(
        this,
        this.#publication,
        this.#operations,
        () => this.#dispatchGeneration,
        this.#dispatchAbort,
        () =>
          this.#dispatchAbort.signal.aborted && inheritedLifecycle?.joinCallbacks !== undefined
            ? inheritedLifecycle.joinCallbacks()
            : joinInteractionWork(this.#dispatchAbort.signal),
      ),
    );
  }

  private admissionFailure(checkClosed = true): InteractionResult<never> | null {
    const error =
      getRenderPublicationControl(this).admission() ??
      (checkClosed && this.#dispatchAbort.signal.aborted ? CLOSED_DISPATCH_ERROR : null);
    return error === null ? null : failure(error);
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
    bindInteractionCallbackSignal(lifecycle, this.#dispatchAbort.signal);
    return Object.freeze({
      validate,
      failure: scope.failure,
      lifecycle,
      prepare: scope.prepare,
    });
  }

  get snapshot(): Handlers.InputInteractionHostSnapshot {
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
    return this.admissionFailure() ?? this.#publication.acquirePublicationLease();
  }

  releasePublicationLease(lease: InputInteractionPublicationLease): InteractionResult<boolean> {
    return this.#publication.releasePublicationLease(lease);
  }

  /** Abort new input admission and settle queued dispatches before teardown. */
  close(): Promise<void> {
    return requestInteractionClose(this.#dispatchAbort.signal, () => this.closeInternal());
  }

  private closeInternal(): Promise<void> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#dispatchGeneration += 1;
    this.#dispatchAbort.abort();
    const failures: unknown[] = [];
    const operation = Promise.allSettled([
      this.#dispatchQueue.close(),
      getRenderPublicationControl(this).joinDispatches(),
    ]).then((results) => {
      failures.push(...this.#elementLifecycle.dispose());
      failures.push(
        ...results.flatMap((result) =>
          result.status === "rejected" ? [result.reason as unknown] : [],
        ),
      );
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
    return this.admissionFailure() ?? this.#publication.prepareArtifacts(artifacts, lease);
  }

  /**
   * Publish a preparation synchronously. Core registries validate and replace
   * their own candidates atomically; this boundary applies them without an
   * observable async gap and restores the previous publication if a registry
   * unexpectedly rejects after preparation.
   */
  commitArtifacts(preparation: InputInteractionArtifactPreparation): InteractionResult<boolean> {
    return this.admissionFailure() ?? this.#operations.commitArtifacts(preparation);
  }

  dispatch(event: InputEvent): InteractionResult<InputInteractionReceipt> {
    return this.synchronously(() => dispatchHostEvent(this.dispatchContext(), event));
  }

  private synchronously<Value>(run: () => InteractionResult<Value>): InteractionResult<Value> {
    const denied = this.admissionFailure();
    if (denied !== null) return denied;
    if (this.#dispatchQueue.closed || this.#lifecycle.signal.aborted) {
      return failure(CLOSED_DISPATCH_ERROR);
    }
    if (!this.#dispatchQueue.beginSynchronous(this.#lifecycle.signal.aborted))
      return failure(SYNCHRONOUS_DISPATCH_BUSY_ERROR);
    try {
      return run();
    } finally {
      this.#dispatchQueue.endSynchronous();
    }
  }

  async dispatchAsync(event: InputEvent): Promise<InteractionResult<InputInteractionReceipt>> {
    assertInteractionQueueWait(this.#dispatchAbort.signal, "dispatchAsync");
    const finalization = getRenderPublicationControl(this).finalization();
    if (finalization !== null) await finalization;
    const denied = this.admissionFailure(false);
    if (denied !== null) return denied;
    if (this.#dispatchQueue.closed || this.#lifecycle.signal.aborted)
      return this.ignoredReceipt(event);
    const dispatchGeneration = this.#dispatchGeneration;
    const guard = nativeDispatchGuard(event);
    const prepare = nativeDispatchPreparation(event);
    const operation = this.#dispatchQueue.enqueue(
      async () => {
        const queuedFinalization = getRenderPublicationControl(this).finalization();
        if (queuedFinalization !== null) await queuedFinalization;
        const rejected = this.admissionFailure();
        if (rejected !== null) return Promise.resolve(rejected);
        const scope = createNativeDispatchScope(this.#lifecycle, guard, prepare);
        return dispatchHostEventAsync(
          this.dispatchContext(scope, this.dispatchEffectScope(scope, dispatchGeneration)),
          event,
          dispatchGeneration,
        );
      },
      () => this.ignoredReceipt(event),
    );
    getRenderPublicationControl(this).trackWork(operation);
    return operation;
  }

  dispatchBatch(
    events: readonly InputEvent[],
  ): readonly InteractionResult<InputInteractionReceipt>[] {
    const denied = this.admissionFailure();
    if (denied !== null) return Object.freeze(events.map(() => denied));
    if (!this.#dispatchQueue.beginSynchronous(this.#lifecycle.signal.aborted)) {
      const rejected = failure(SYNCHRONOUS_DISPATCH_BUSY_ERROR);
      return Object.freeze(events.map(() => rejected));
    }
    try {
      return dispatchHostBatch(this.dispatchContext(), events);
    } finally {
      this.#dispatchQueue.endSynchronous();
    }
  }

  async dispatchBatchAsync(
    events: readonly InputEvent[],
  ): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
    assertInteractionQueueWait(this.#dispatchAbort.signal, "dispatchBatchAsync");
    const finalization = getRenderPublicationControl(this).finalization();
    if (finalization !== null) await finalization;
    const denied = this.admissionFailure(false);
    if (denied !== null) return Object.freeze(events.map(() => denied));
    if (this.#dispatchQueue.closed || this.#lifecycle.signal.aborted)
      return Object.freeze(events.map((event) => this.ignoredReceipt(event)));
    const dispatchGeneration = this.#dispatchGeneration;
    const queueGeneration = this.#dispatchQueue.generation;
    const operation = this.#dispatchQueue.enqueue(
      async () => {
        const queuedFinalization = getRenderPublicationControl(this).finalization();
        if (queuedFinalization !== null) await queuedFinalization;
        const rejected = this.admissionFailure();
        return rejected !== null
          ? Promise.resolve(Object.freeze(events.map(() => rejected)))
          : dispatchHostBatchAsync(
              this.dispatchContext(),
              events,
              queueGeneration,
              dispatchGeneration,
            );
      },
      () => Object.freeze(events.map((event) => this.ignoredReceipt(event))),
    );
    getRenderPublicationControl(this).trackWork(operation);
    return operation;
  }

  private ignoredReceipt(event: InputEvent): InteractionResult<InputInteractionReceipt> {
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
    return this.admissionFailure() ?? this.#operations.capturePointer(targetId);
  }

  releasePointerCapture(): InteractionResult<boolean> {
    return this.admissionFailure() ?? this.#operations.releasePointerCapture();
  }

  /** Apply a host-owned focus transition supplied by native focus evidence. */
  focusNode(nodeId: bigint | null): InteractionResult<bigint | null> {
    return this.admissionFailure() ?? this.#operations.focusNode(nodeId);
  }

  /** Apply an application focus request, refused while a dispatch owns input state. */
  requestFocus(nodeId: bigint): InteractionResult<bigint | null> {
    return this.synchronously(() => this.#operations.focusNode(nodeId, undefined, true));
  }

  /** Focus `nodeId` at the next publication commit if eligible; safe during dispatch. */
  requestFocusOnPublication(nodeId: bigint): void {
    this.#publication.requestFocusOnPublication(nodeId);
  }

  takeFocusReveal = (id: bigint | null): boolean => this.#publication.takeFocusReveal(id);

  cancelPointer(): InteractionResult<PointerOutcome> {
    return this.admissionFailure() ?? this.#operations.cancelPointer();
  }

  async cancelPointerAsync(
    dispatchGeneration = this.#dispatchGeneration,
  ): Promise<InteractionResult<PointerOutcome>> {
    assertInteractionQueueWait(this.#dispatchAbort.signal, "cancelPointerAsync");
    return this.admissionFailure() ?? this.#operations.cancelPointerAsync(dispatchGeneration);
  }

  replaceArtifacts(
    artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
    return this.admissionFailure() ?? this.#operations.replaceArtifacts(artifacts);
  }
}
