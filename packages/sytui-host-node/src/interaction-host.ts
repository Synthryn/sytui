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
  type InteractionError,
  type InteractionResult,
  type KeyboardOutcome,
  type PointerEventMetadata,
  type PointerOutcome,
} from "@sytui/core";
import type {
  InputFocusEvent,
  InputKeyEvent,
  InputMouseEvent,
  InputNativeHitTest,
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
import {
  dispatchMouseEventAsync,
  hoverOwnerFor,
  type MouseDispatchOptions,
} from "./interaction-mouse.ts";
import {
  dispatchPaste as dispatchPasteInput,
  dispatchPasteAsync as dispatchPasteInputAsync,
  pasteReceipt,
} from "./interaction-keyboard.ts";
import { createInteractionReceipt, failure } from "./interaction-dispatch-support.ts";
import {
  dispatchInteractionFocus,
  dispatchInteractionFocusAsync,
  dispatchInteractionKey,
  dispatchInteractionKeyAsync,
  dispatchInteractionResize,
  dispatchInteractionResizeAsync,
  dispatchInteractionSignal,
  dispatchInteractionSignalAsync,
  dispatchInteractionText,
  dispatchInteractionTextAsync,
  cancelInteractionComposition,
  cancelInteractionCompositionAsync,
  ASYNC_INTERACTION_ABORTED,
  type LifecycleContext,
} from "./interaction-lifecycle.ts";
import {
  createWheelBurst,
  dispatchWheelBurst,
  dispatchWheelBurstAsync,
} from "./interaction-wheel.ts";
import {
  createAsyncInteractionDispatchQueue,
  type AsyncInteractionDispatchQueue,
} from "./interaction-dispatch-queue.ts";
import { repeatWheelReceipt, repeatWheelReceiptAsync } from "./interaction-wheel-receipts.ts";
import { InputInteractionElementLifecycle } from "./interaction-element-lifecycle.ts";
import { InputInteractionHostOperations } from "./interaction-host-operations.ts";
import { nativeCaptureEligible, resolveNativeHitTest } from "./interaction-native-hit-test.ts";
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

const SYNCHRONOUS_DISPATCH_BUSY_ERROR: InteractionError = Object.freeze({
  code: "interaction-event-failed",
  operation: "interaction.dispatch",
  expected: Object.freeze(["no asynchronous interaction dispatch in progress"]),
  received: Object.freeze(["an asynchronous interaction dispatch is in progress"]),
  remedy: "await pending asynchronous interaction dispatches before dispatching synchronously",
  severity: "error",
  redacted: true,
});

const CLOSED_DISPATCH_ERROR: InteractionError = Object.freeze({
  code: "interaction-event-failed",
  operation: "interaction.dispatch",
  expected: Object.freeze(["an open interaction host"]),
  received: Object.freeze(["the interaction host is closed"]),
  remedy: "create a new interaction host before dispatching input",
  severity: "error",
  redacted: true,
});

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
  #nativeHitTest: InputNativeHitTest | null | undefined;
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

  private lifecycleContext(dispatchGeneration = this.#dispatchGeneration): LifecycleContext {
    return {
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
      lifecycle: this.#lifecycle,
      cancelPointer: () => this.cancelPointer(),
      cancelPointerAsync: () => this.cancelPointerAsync(dispatchGeneration),
      dispatchKey: (event) => this.dispatchKey(event),
      dispatchKeyAsync: (event) => this.dispatchKeyAsync(event, dispatchGeneration),
      receipt: this.#receipt,
      setTerminalFocused: (focused) => {
        this.#terminalFocused = focused;
      },
      setViewport: (viewport) => {
        this.#viewport = viewport;
      },
      compositionActive: this.#compositionActive,
      setCompositionActive: (active) => {
        this.#compositionActive = active;
      },
      routeGeneration: this.#routeGeneration,
      setRouteGeneration: (generation) => {
        this.#routeGeneration = generation;
      },
      isCurrent: () => this.isCurrentDispatch(dispatchGeneration),
    };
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
      lifecycleContext: (generation) => this.lifecycleContext(generation),
      mouseDispatchOptions: (generation) => this.mouseDispatchOptions(generation),
      pointer: this.#pointer,
      publication: this.#publication,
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
    if (!this.beginSynchronousDispatch()) return failure(SYNCHRONOUS_DISPATCH_BUSY_ERROR);
    try {
      return this.dispatchUnlocked(event);
    } finally {
      this.endSynchronousDispatch();
    }
  }

  private dispatchUnlocked(event: InputParserEvent): InteractionResult<InputInteractionReceipt> {
    const previousFocus = this.#focus.state.focusedNodeId;
    const previousHover = hoverOwnerFor(this.#pointer);
    const route = this.synchronizeRoute(event.routeGeneration);
    if (!route.ok) return failure(route.error);
    const previousNativeHitTest = this.#nativeHitTest;
    this.#nativeHitTest = event.type === "mouse" ? event.nativeHitTest : undefined;
    try {
      let result: InteractionResult<InputInteractionReceipt>;
      switch (event.type) {
        case "key":
          result = this.dispatchKey(event);
          break;
        case "mouse":
          return this.dispatchMouse(
            event,
            event.delta,
            event.deltaColumn ?? 0,
            previousFocus,
            previousHover,
          );
        case "focus":
          result = dispatchInteractionFocus(this.lifecycleContext(), event);
          break;
        case "resize":
          result = dispatchInteractionResize(this.lifecycleContext(), event);
          break;
        case "text":
          result = dispatchInteractionText(this.lifecycleContext(), event);
          break;
        case "paste":
          result = this.dispatchPaste(event);
          break;
        case "control":
        case "eof":
        case "error":
        case "reply":
          result = this.#receipt(event, "ignored", false, null, null, null);
          break;
        case "signal":
          if (event.signal === "suspend") {
            const cancelled = this.cancelPointer();
            if (!cancelled.ok) return failure(cancelled.error);
          }
          result = dispatchInteractionSignal(this.lifecycleContext(), event);
          break;
      }
      return this.#operations.finishDispatch(result, previousFocus, previousHover);
    } finally {
      this.#nativeHitTest = previousNativeHitTest;
    }
  }

  async dispatchAsync(
    event: InputParserEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const dispatchGeneration = this.#dispatchGeneration;
    return this.#dispatchQueue.enqueue(
      () => this.dispatchAsyncUnlocked(event, dispatchGeneration),
      () => this.ignoredReceipt(event),
    );
  }

  private async dispatchAsyncUnlocked(
    event: InputParserEvent,
    dispatchGeneration = this.#dispatchGeneration,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    if (!this.isCurrentDispatch(dispatchGeneration)) return this.ignoredReceipt(event);
    const previousFocus = this.#focus.state.focusedNodeId;
    const previousHover = hoverOwnerFor(this.#pointer);
    if (event.type === "mouse" && this.#operations.pendingPointerCancellation !== null) {
      const cancellation = await this.#operations.pendingPointerCancellation;
      if (!cancellation.ok) return failure(cancellation.error);
      if (!this.isCurrentDispatch(dispatchGeneration)) return this.ignoredReceipt(event);
    }
    const route = await this.synchronizeRouteAsync(event.routeGeneration, dispatchGeneration);
    if (!route.ok) {
      if (route.error === ASYNC_INTERACTION_ABORTED) return this.ignoredReceipt(event);
      return failure(route.error);
    }
    if (!this.isCurrentDispatch(dispatchGeneration)) return this.ignoredReceipt(event);
    const previousNativeHitTest = this.#nativeHitTest;
    this.#nativeHitTest = event.type === "mouse" ? event.nativeHitTest : undefined;
    try {
      const result = await (async (): Promise<InteractionResult<InputInteractionReceipt>> => {
        switch (event.type) {
          case "key":
            return this.dispatchKeyAsync(event, dispatchGeneration);
          case "mouse":
            return dispatchMouseEventAsync(
              this.mouseDispatchOptions(dispatchGeneration),
              event,
              event.delta,
              event.deltaColumn ?? 0,
            );
          case "focus":
            return this.dispatchFocusAsync(event, dispatchGeneration);
          case "resize":
            return dispatchInteractionResizeAsync(this.lifecycleContext(dispatchGeneration), event);
          case "text":
            return this.dispatchTextAsync(event, dispatchGeneration);
          case "paste":
            return this.dispatchPasteAsync(event);
          case "control":
          case "eof":
          case "error":
          case "reply":
            return this.#receipt(event, "ignored", false, null, null, null);
          case "signal":
            if (event.signal === "suspend") {
              const cancelled = await this.cancelPointerAsync(dispatchGeneration);
              if (!cancelled.ok) return failure(cancelled.error);
            }
            return this.dispatchSignalAsync(event, dispatchGeneration);
        }
      })();
      if (!result.ok && result.error === ASYNC_INTERACTION_ABORTED) {
        return this.ignoredReceipt(event);
      }
      return this.#operations.finishDispatch(result, previousFocus, previousHover);
    } finally {
      this.#nativeHitTest = previousNativeHitTest;
    }
  }

  dispatchBatch(
    events: readonly InputParserEvent[],
  ): readonly InteractionResult<InputInteractionReceipt>[] {
    if (!this.beginSynchronousDispatch()) {
      const rejected = failure<InputInteractionReceipt>(SYNCHRONOUS_DISPATCH_BUSY_ERROR);
      return Object.freeze(events.map(() => rejected));
    }
    try {
      return this.dispatchBatchUnlocked(events);
    } finally {
      this.endSynchronousDispatch();
    }
  }

  private dispatchBatchUnlocked(
    events: readonly InputParserEvent[],
  ): readonly InteractionResult<InputInteractionReceipt>[] {
    const results: InteractionResult<InputInteractionReceipt>[] = [];
    let index = 0;
    while (index < events.length) {
      const burst = createWheelBurst(events, index, (event) =>
        this.#operations.authorizeWheel(event),
      );
      if (burst === null) {
        const event = events[index];
        if (event === undefined) break;
        results.push(this.dispatchUnlocked(event));
        index += 1;
        continue;
      }
      results.push(
        ...dispatchWheelBurst(
          burst,
          (event, delta, deltaColumn) => this.dispatchMouse(event, delta, deltaColumn),
          (event, value) =>
            repeatWheelReceipt(
              event,
              value,
              this.#onMouse,
              this.#onMouseAsync !== undefined,
              (wheelEvent, handled, targetId) =>
                this.#receipt(wheelEvent, "pointer", handled, targetId, null, null),
            ),
        ),
      );
      index += burst.events.length;
    }
    return Object.freeze(results);
  }

  async dispatchBatchAsync(
    events: readonly InputParserEvent[],
  ): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
    const dispatchGeneration = this.#dispatchGeneration;
    const queueGeneration = this.#dispatchQueue.generation;
    return this.#dispatchQueue.enqueue(
      () => this.dispatchBatchAsyncUnlocked(events, queueGeneration, dispatchGeneration),
      () => Object.freeze(events.map((event) => this.ignoredReceipt(event))),
    );
  }

  private async dispatchBatchAsyncUnlocked(
    events: readonly InputParserEvent[],
    queueGeneration: number,
    dispatchGeneration: number,
  ): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
    const results: InteractionResult<InputInteractionReceipt>[] = [];
    let index = 0;
    while (index < events.length) {
      if (
        this.#dispatchQueue.closed ||
        !this.isCurrentDispatch(dispatchGeneration) ||
        this.#dispatchQueue.generation !== queueGeneration
      ) {
        results.push(...events.slice(index).map((event) => this.ignoredReceipt(event)));
        break;
      }
      const burst = createWheelBurst(events, index, (event) =>
        this.#operations.authorizeWheel(event),
      );
      if (burst === null) {
        const event = events[index];
        if (event === undefined) break;
        results.push(await this.dispatchAsyncUnlocked(event, dispatchGeneration));
        index += 1;
        continue;
      }
      results.push(
        ...(await dispatchWheelBurstAsync(
          burst,
          (event, delta, deltaColumn) =>
            this.dispatchMouseAsync(event, dispatchGeneration, delta, deltaColumn),
          (event, value) =>
            repeatWheelReceiptAsync(
              event,
              value,
              this.#onMouse,
              this.#onMouseAsync,
              this.#lifecycle,
              (wheelEvent, handled, targetId) =>
                this.#receipt(wheelEvent, "pointer", handled, targetId, null, null),
            ),
        )),
      );
      index += burst.events.length;
    }
    return Object.freeze(results);
  }

  private beginSynchronousDispatch(): boolean {
    return this.#dispatchQueue.beginSynchronous(this.#lifecycle.signal.aborted);
  }

  private endSynchronousDispatch(): void {
    this.#dispatchQueue.endSynchronous();
  }

  private ignoredReceipt(event: InputParserEvent): InteractionResult<InputInteractionReceipt> {
    return this.#receipt(event, "ignored", false, null, null, null);
  }

  private isCurrentDispatch(dispatchGeneration: number): boolean {
    return (
      dispatchGeneration === this.#dispatchGeneration &&
      !this.#dispatchAbort.signal.aborted &&
      !this.#lifecycle.signal.aborted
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

  private dispatchKey(event: InputKeyEvent): InteractionResult<InputInteractionReceipt> {
    return dispatchInteractionKey(this.lifecycleContext(), event);
  }

  private dispatchKeyAsync(
    event: InputKeyEvent,
    dispatchGeneration = this.#dispatchGeneration,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchInteractionKeyAsync(this.lifecycleContext(dispatchGeneration), event);
  }

  private dispatchMouse(
    event: InputMouseEvent,
    wheelDelta: number = event.delta,
    wheelDeltaColumn: number = event.deltaColumn ?? 0,
    previousFocus: bigint | null = this.#focus.state.focusedNodeId,
    previousHover: bigint | null = hoverOwnerFor(this.#pointer),
  ): InteractionResult<InputInteractionReceipt> {
    return this.#operations.dispatchMouse(
      event,
      wheelDelta,
      wheelDeltaColumn,
      previousFocus,
      previousHover,
    );
  }

  private async dispatchMouseAsync(
    event: InputMouseEvent,
    dispatchGeneration = this.#dispatchGeneration,
    wheelDelta: number = event.delta,
    wheelDeltaColumn: number = event.deltaColumn ?? 0,
    previousFocus: bigint | null = this.#focus.state.focusedNodeId,
    previousHover: bigint | null = hoverOwnerFor(this.#pointer),
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return this.#operations.dispatchMouseAsync(
      event,
      dispatchGeneration,
      wheelDelta,
      wheelDeltaColumn,
      previousFocus,
      previousHover,
    );
  }

  private mouseDispatchOptions(
    dispatchGeneration = this.#dispatchGeneration,
  ): MouseDispatchOptions<InputInteractionReceipt> {
    return {
      activePointer: this.#activePointer,
      commands: this.#commands,
      dispatcher: this.#dispatcher,
      focus: this.#focus,
      hitTester: this.#hitTester,
      onCommand: this.#onCommand,
      onCommandAsync: this.#onCommandAsync,
      onMouse: this.#onMouse,
      onMouseAsync: this.#onMouseAsync,
      lifecycle: this.#lifecycle,
      isCurrent: () => this.isCurrentDispatch(dispatchGeneration),
      pointer: this.#pointer,
      pointerTargetAllowed: (targetId, ownerId) =>
        this.#operations.pointerTargetAllowed(targetId, ownerId),
      beforeFocus: () => cancelInteractionComposition(this.lifecycleContext()),
      beforeFocusAsync: () =>
        cancelInteractionCompositionAsync(this.lifecycleContext(dispatchGeneration)),
      receipt: (event, handled, targetId, command, pointer) =>
        this.#receipt(event, "pointer", handled, targetId, command, null, pointer),
      setActivePointer: (activePointer) => {
        this.#activePointer = activePointer;
      },
      setPointerMetadata: (pointer) => {
        this.#lastPointerMetadata = pointer;
      },
    };
  }

  private dispatchFocusAsync(
    event: InputFocusEvent,
    dispatchGeneration = this.#dispatchGeneration,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchInteractionFocusAsync(this.lifecycleContext(dispatchGeneration), event);
  }

  private dispatchSignalAsync(
    event: InputSignalEvent,
    dispatchGeneration = this.#dispatchGeneration,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchInteractionSignalAsync(this.lifecycleContext(dispatchGeneration), event);
  }

  private dispatchTextAsync(
    event: InputTextEvent,
    dispatchGeneration = this.#dispatchGeneration,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchInteractionTextAsync(this.lifecycleContext(dispatchGeneration), event);
  }

  private dispatchPaste(event: InputPasteEvent): InteractionResult<InputInteractionReceipt> {
    const handled = dispatchPasteInput(event, this.#onPaste, this.#onPasteAsync !== undefined);
    if (!handled.ok) return handled;
    return pasteReceipt(event, handled.value, this.#focus.state.focusedNodeId, this.#receipt);
  }

  private async dispatchPasteAsync(
    event: InputPasteEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const handled = await dispatchPasteInputAsync(
      event,
      this.#onPasteAsync ?? this.#onPaste,
      this.#lifecycle,
    );
    if (!handled.ok) return handled;
    return pasteReceipt(event, handled.value, this.#focus.state.focusedNodeId, this.#receipt);
  }
}
