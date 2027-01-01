import { FrameHold } from "./frame-hold.ts";
import { observeRejection } from "../runtime/promise-observation.ts";
import {
  APP_ERROR_CAUSES,
  LIFECYCLE_CANCELLATIONS,
  REQUESTED_CLOSE_CANCELLATIONS,
  TerminalAppError,
  isLifecycleCancellation,
  isRequestedCloseCancellation,
  toAppError,
} from "./app-error.ts";
import { DeferredInputRenderSlot } from "./app-deferred-input-render.ts";
import { renderInputFrame, retryAfterNativeAbort, runRenderSeries } from "./app-render-series.ts";
import { isNativeOutputAbortCancellation } from "./native-output.ts";
import {
  registerTerminalPresentationRender,
  shouldRenderTerminalInput,
  waitForTerminalPresentations,
  writeTerminalNativeOnly,
  type TerminalPresentation,
} from "./render-publication-private.ts";
import { admitHostInput } from "./app-support.ts";
import { writeAppFrame } from "./app-frame-write.ts";
import { RenderCoverage } from "./app-render-coverage.ts";
import {
  type TerminalAppRenderReason,
  type TerminalAppRenderContext,
  type TerminalAppRenderResult,
  registerTerminalAppRenderWait,
  combineRenderFailures,
  executeTerminalRender,
  renderOperation,
  type TerminalRenderExecutionOptions,
} from "./app-render-publication.ts";
import { isOwnedNativeLoaderError } from "./native-loader-error.ts";
import { isOwnedNativeCursorCapabilityError } from "./native-cell-opacity-error.ts";
import type { EncoderProfile } from "./platform-profile.ts";
import type {
  NodeHostCloseReport,
  NodeHostReadReceipt,
  NodeHostWriteReceipt,
  NodeTerminalHost,
} from "./host-node.ts";
import { getRenderPublicationControl } from "./render-publication-control.ts";
import { type InputInteractionHost, type InputInteractionReceipt } from "./interaction-host.ts";
import type { CellFrame, ResourceProfile } from "../spec/index.ts";
import type { InputEvent } from "./index.ts";
import { LayoutHeight } from "./layout-height.ts";
import {
  ReentrantQueueWaitError,
  getInteractionHandlerCause,
  isInteractionOperationOwner,
  requestInteractionClose,
  rejectInteractionOnAbort,
  joinInteractionWork,
} from "./interaction-handlers.ts";
import { trackFrame } from "./resize-hold.ts";
import {
  normalizeTerminalResourceProfile,
  type TerminalResourceProfile,
} from "./resource-profile.ts";

export type {
  TerminalAppRenderReason,
  TerminalAppRenderContext,
  TerminalAppRenderOutput,
  TerminalAppNativeOnlyRenderOutput,
  TerminalAppRenderResult,
} from "./app-render-publication.ts";

export interface TerminalAppOptions {
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly profile: EncoderProfile;
  readonly render: (
    context: TerminalAppRenderContext,
  ) => TerminalAppRenderResult | Promise<TerminalAppRenderResult>;
  readonly resourceProfile: TerminalResourceProfile;
  /** Runs before the first frame is composed. */
  readonly beforeInitialRender?: () => void | Promise<void>;
  readonly beforeHostClose?: () => void | Promise<void>;
}

export interface TerminalAppInputRouteIdentity {
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
}

export type TerminalAppInputAdmissionPolicy = (
  events: readonly InputEvent[],
  route: TerminalAppInputRouteIdentity,
) => readonly InputEvent[];

export interface TerminalAppRequestRenderOptions {
  /**
   * Resolve the caller after recording a repaint requested from an active
   * input handler. The frame still commits after that handler returns.
   */
  readonly settleDuringInput?: "acknowledge";
}

export type TerminalAppState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

export interface TerminalAppSnapshot {
  readonly frameId: string | null;
  readonly framesWritten: number;
  readonly inputEvents: number;
  readonly state: TerminalAppState;
}

export interface TerminalAppStepReceipt {
  readonly events: readonly InputInteractionReceipt[];
  readonly input: NodeHostReadReceipt;
  readonly output: NodeHostWriteReceipt | null;
  readonly outcome: "eof" | "events" | "unavailable";
}

export interface TerminalAppRunReceipt {
  readonly close: NodeHostCloseReport;
  readonly error: NodeHostReadReceipt["error"];
  readonly framesWritten: number;
  readonly inputEvents: number;
  readonly outcome: "closed" | "eof" | "unavailable";
  readonly steps: number;
}

export class TerminalApp {
  readonly #host: NodeTerminalHost;
  readonly #interaction: InputInteractionHost;
  readonly #render: TerminalAppOptions["render"];
  readonly #resourceProfile: ResourceProfile;
  readonly #beforeInitialRender: TerminalAppOptions["beforeInitialRender"];
  #beforeHostClose: TerminalAppOptions["beforeHostClose"];
  #closeOperation: Promise<NodeHostCloseReport> | null = null;
  #closeReason: "automatic" | "requested" | null = null;
  #frame: CellFrame | null = null;
  #nativeFrameId: string | null = null;
  #sessionGeneration: string | null = null;
  #focusRepaint = false; // publication moved focus away from the painted frame
  #framesWritten = 0;
  #inputEvents = 0;
  #requestRenderOperation: Promise<NodeHostWriteReceipt | null> | null = null;
  #requestRenderRerun = false;
  #requestRenderDispatchWait = false;
  readonly #coverage = new RenderCoverage();
  readonly #frames = new FrameHold(() => this.#host.frameDrawn());
  #renderTail: Promise<void> = Promise.resolve();
  #renderFailure: Readonly<{ cause: unknown }> | null = null;
  #runOperation: Promise<TerminalAppRunReceipt> | null = null;
  #startOperation: Promise<TerminalAppSnapshot> | null = null;
  #failure: TerminalAppError | null = null;
  readonly #deferredInputRender = new DeferredInputRenderSlot();
  readonly #cleanupFailures: unknown[] = [];
  #inputDispatching = false;
  #stepReading = false;
  #lifecycleAbort = new AbortController();
  #lifecycleGeneration = 0;
  #stepTail: Promise<void> = Promise.resolve();
  #state: TerminalAppState = "new";
  #transactionNumber = 0;
  #inputAdmissionPolicy: TerminalAppInputAdmissionPolicy | null = null;
  readonly layout = new LayoutHeight(() => this.#host.snapshot.session.geometry);

  constructor(options: TerminalAppOptions) {
    this.#host = options.host;
    this.#interaction = options.interaction;
    getRenderPublicationControl(this.#interaction);
    registerTerminalAppRenderWait(this, () => this.waitForScheduledRender());
    registerTerminalPresentationRender(this, async (presentation) => {
      await getRenderPublicationControl(this.#interaction).joinDispatches();
      return this.enqueueRender(() =>
        this.renderFrame("refresh", [], this.#lifecycleGeneration, presentation),
      );
    });
    this.#render = options.render;
    this.#resourceProfile = normalizeTerminalResourceProfile(options.resourceProfile);
    this.#beforeInitialRender = options.beforeInitialRender;
    this.#beforeHostClose = options.beforeHostClose;
  }

  setBeforeHostClose(callback: NonNullable<TerminalAppOptions["beforeHostClose"]>): void {
    if (this.#state !== "new") {
      throw this.invalidState("setBeforeHostClose", this.#state);
    }
    if (this.#beforeHostClose !== undefined) {
      throw new TerminalAppError(
        "SYTUI_APP_INVALID_STATE",
        "a terminal app without an existing before-host-close hook",
        "before-host-close hook already configured",
        "configure one pre-close hook before starting the terminal app",
      );
    }
    this.#beforeHostClose = callback;
  }

  setInputAdmissionPolicy(policy: TerminalAppInputAdmissionPolicy): void {
    if (this.#state !== "new" || this.#inputAdmissionPolicy !== null) {
      throw this.invalidState("setInputAdmissionPolicy", this.#state);
    }
    this.#inputAdmissionPolicy = policy;
  }

  get snapshot(): TerminalAppSnapshot {
    return Object.freeze({
      frameId: this.#frame?.frameId ?? this.#nativeFrameId,
      framesWritten: this.#framesWritten,
      inputEvents: this.#inputEvents,
      state: this.#state,
    });
  }

  isInputHandlerContext(): boolean {
    return isInteractionOperationOwner(
      getRenderPublicationControl(this.#interaction).callbackOwner,
    );
  }

  async whenIdle(): Promise<void> {
    const denied = this.queueWaitFailure("whenIdle");
    if (denied !== null) return Promise.reject(denied);
    return this.waitForScheduledRender();
  }

  private async waitForScheduledRender(): Promise<void> {
    const deferred = this.#deferredInputRender.pending;
    await waitForTerminalPresentations(this);
    await Promise.all([this.#requestRenderOperation, this.#renderTail, deferred]);
    if (this.#renderFailure !== null) throw this.#renderFailure.cause;
  }

  start(): Promise<TerminalAppSnapshot> {
    if (this.#state === "active") return Promise.resolve(this.snapshot);
    const denied = this.queueWaitFailure("start");
    if (denied !== null) return Promise.reject(denied);
    if (this.#state === "opening" && this.#startOperation !== null) return this.#startOperation;
    if (this.#state !== "new") {
      return Promise.reject(this.invalidState("start", this.#state));
    }
    const lifecycleGeneration = this.#lifecycleGeneration;
    this.#state = "opening";
    const operation = this.startExclusive(lifecycleGeneration);
    let tracked: Promise<TerminalAppSnapshot>;
    tracked = operation.then(
      (snapshot) => {
        if (this.#startOperation === tracked) this.#startOperation = null;
        return snapshot;
      },
      (cause: unknown) => {
        if (this.#startOperation === tracked) this.#startOperation = null;
        throw cause;
      },
    );
    this.#startOperation = tracked;
    return tracked;
  }

  private async startExclusive(lifecycleGeneration: number): Promise<TerminalAppSnapshot> {
    try {
      const host = await this.#host.open();
      this.assertLifecycle(lifecycleGeneration, "start");
      if (host.acceptedRoute === null) {
        throw new TerminalAppError(
          "SYTUI_APP_INVALID_STATE",
          "an opened host with an accepted route",
          "missing accepted terminal route",
          "open the host from one validated terminal route",
        );
      }
      await this.#beforeInitialRender?.();
      await retryAfterNativeAbort(() =>
        this.enqueueRender(() => {
          this.assertLifecycle(lifecycleGeneration, "start");
          return this.renderFrame("initial", [], lifecycleGeneration);
        }),
      );
      this.assertLifecycle(lifecycleGeneration, "start");
      this.#state = "active";
      return this.snapshot;
    } catch (cause: unknown) {
      if (this.#state === "opening" && this.#lifecycleGeneration === lifecycleGeneration) {
        this.#state = "failed";
      }
      try {
        await this.closeInternal("automatic");
      } catch (cleanup: unknown) {
        throw combineRenderFailures(cause, [cleanup]);
      }
      if (isOwnedNativeLoaderError(cause) || isOwnedNativeCursorCapabilityError(cause)) throw cause;
      throw toAppError("start terminal app", cause);
    }
  }

  step(): Promise<TerminalAppStepReceipt> {
    const denied = this.queueWaitFailure("step");
    if (denied !== null) return Promise.reject(denied);
    const operation = this.#stepTail.then(() => this.stepOnce());
    this.#stepTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  requestRender(options?: TerminalAppRequestRenderOptions): Promise<NodeHostWriteReceipt | null> {
    if (this.#state !== "active") {
      return Promise.reject(this.invalidState("requestRender", this.#state));
    }
    this.#coverage.request();
    const ownedRender = isInteractionOperationOwner(this);
    if (options?.settleDuringInput !== "acknowledge") {
      const denied = this.queueWaitFailure("requestRender");
      if (denied !== null) return Promise.reject(denied);
    }
    if (ownedRender) {
      this.#requestRenderRerun = true;
      return Promise.resolve(null);
    }
    // Native routing hands the handlers their events one at a time; a render between two events
    // of one read would present the state the first left behind on its own.
    const routing =
      (this.#stepReading && this.#host.nativeInputRouting) || this.leavesFramesToSteps;
    if (this.#inputDispatching || routing) {
      const deferred = this.#deferredInputRender.defer();
      if (routing || options?.settleDuringInput === "acknowledge") {
        observeRejection(deferred);
        return Promise.resolve(null);
      }
      return deferred;
    }
    const acknowledge = this.isInputHandlerContext();
    if (acknowledge) this.#requestRenderDispatchWait = true;
    if (this.#requestRenderOperation !== null) {
      this.#requestRenderRerun = true;
      return acknowledge ? Promise.resolve(null) : this.#requestRenderOperation;
    }
    const tracked: Promise<NodeHostWriteReceipt | null> = this.requestRenderSeries().catch(
      async (cause: unknown) => {
        this.#requestRenderRerun = false;
        const wasActive = this.#state === "active";
        const closing = this.#state === "closing";
        if (!closing) {
          this.#failure ??= toAppError("refresh terminal app", cause);
          if (wasActive) this.#state = "failed";
        }
        if (this.#requestRenderOperation === tracked) this.#requestRenderOperation = null;
        if (this.#closeOperation === null && this.#state !== "closed") {
          try {
            await this.closeInternal("automatic");
          } catch (cleanup: unknown) {
            throw combineRenderFailures(cause, [cleanup]);
          }
        }
        throw cause;
      },
    );
    this.#requestRenderOperation = tracked;
    if (acknowledge) {
      observeRejection(tracked);
      return Promise.resolve(null);
    }
    return tracked;
  }

  /** Start no more frames; resolves once the one being drawn is done. */
  holdFrames(): Promise<void> {
    return this.#frames.hold();
  }

  releaseFrames(): void {
    this.#frames.release();
  }

  /** Require a complete frame after a synchronous terminal suspend/resume. */
  invalidateForTerminalRecovery(): void {
    this.#frame = null;
    this.#nativeFrameId = null;
  }

  run(): Promise<TerminalAppRunReceipt> {
    const denied = this.queueWaitFailure("run");
    if (denied !== null) return Promise.reject(denied);
    if (this.#runOperation !== null) return this.#runOperation;
    const operation = this.runLoop();
    this.#runOperation = operation;
    return operation;
  }

  close(): Promise<NodeHostCloseReport> {
    return requestInteractionClose(this, () => this.closeInternal("requested"));
  }

  private closeInternal(
    reason: "automatic" | "requested",
    preserveFailureState = false,
  ): Promise<NodeHostCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#lifecycleGeneration += 1;
    this.#closeReason = reason;
    if (!preserveFailureState) this.#state = "closing";
    this.#lifecycleAbort.abort();
    this.#host.keepInput();
    // A handler that lent the terminal may wait for the other program long after this close.
    if (this.#frames.held) this.#interaction.abandonCallbacks();
    this.#frames.close();
    this.#deferredInputRender.reject(this.lifecycleCancellation("requestRender"));
    const interactionClose =
      reason === "requested"
        ? this.#interaction.close()
        : this.#interaction.cancelPendingDispatches();
    // Close the host first so pending reads are cancelled, then join the app and interaction
    // queues: otherwise a queued repaint or dispatch can commit after the app reports closed.
    const actualWork = Promise.allSettled([joinInteractionWork(this), interactionClose]);
    const beforeHostClose = actualWork.then(() => this.#beforeHostClose?.());
    const beforeHostCloseResult = beforeHostClose.then(
      () => null,
      (cause: unknown) => Object.freeze({ cause }),
    );
    const hostClose = beforeHostClose.then(
      () => this.#host.close(),
      () => this.#host.close(),
    );
    const operation = Promise.allSettled([
      hostClose,
      beforeHostCloseResult,
      interactionClose,
      actualWork.then((results) => {
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason as unknown] : [],
        );
        if (failures.length > 0) throw combineRenderFailures(failures[0], failures.slice(1));
        return undefined;
      }),
      this.#stepTail,
      this.#renderTail,
      waitForTerminalPresentations(this),
    ]).then((results) => {
      const [hostResult, beforeResult] = results;
      const failures = [
        ...this.#cleanupFailures,
        ...results.flatMap((result) =>
          result.status === "rejected" ? [result.reason as unknown] : [],
        ),
      ];
      if (beforeResult.status === "fulfilled" && beforeResult.value !== null)
        failures.push(beforeResult.value.cause);
      if (hostResult.status === "rejected") this.#state = "failed";
      else this.#state = hostResult.value.outcome === "closed" ? "closed" : "failed";
      if (failures.length > 0) throw combineRenderFailures(failures[0], failures.slice(1));
      if (hostResult.status === "rejected") throw hostResult.reason;
      return hostResult.value;
    });
    this.#closeOperation = operation;
    return operation;
  }

  private async runLoop(): Promise<TerminalAppRunReceipt> {
    let outcome: "closed" | "eof" | "unavailable" = "unavailable";
    let error: NodeHostReadReceipt["error"] = null;
    let steps = 0,
      close: NodeHostCloseReport;
    try {
      await this.start();
      while (this.#state === "active") {
        const step = await this.step();
        steps += 1;
        if (this.#failure !== null) throw this.#failure;
        if (step.outcome !== "events") {
          if (step.outcome === "unavailable" && this.#closeReason === "requested") {
            outcome = "closed";
          } else {
            outcome = step.outcome;
            error = step.input.error;
          }
          break;
        }
      }
      close = await this.closeInternal("automatic");
      if (this.#failure !== null) throw this.#failure;
      if (this.#closeReason === "requested") {
        outcome = close.outcome === "closed" ? "closed" : "unavailable";
        if (outcome === "unavailable") error = close.issues[0]?.error ?? null;
      }
    } catch (cause: unknown) {
      try {
        close = await this.closeInternal("automatic");
      } catch (cleanup: unknown) {
        throw combineRenderFailures(cause, [cleanup]);
      }
      if (this.#failure !== null) throw this.#failure;
      if (this.#closeReason !== "requested" || !isRequestedCloseCancellation(cause)) throw cause;
      // What the requested close cut off is no failure of the run; what the close reports is.
      if (close.outcome !== "closed") throw close.issues[0]?.error ?? cause;
      outcome = "closed";
      error = null;
    }
    return Object.freeze({
      close,
      error,
      framesWritten: this.#framesWritten,
      inputEvents: this.#inputEvents,
      outcome,
      steps,
    });
  }

  private async stepOnce(): Promise<TerminalAppStepReceipt> {
    try {
      return await this.stepOnceInternal();
    } catch (cause: unknown) {
      if (this.#state === "active") {
        if (cause instanceof TerminalAppError) {
          this.#failure ??= toAppError("run terminal app step", cause);
        }
        this.#state = "failed";
        // The step is still unwinding, so closeInternal joins its tail without
        // blocking this rejection. The host is closed immediately and the
        // close report settles after the failed step releases the tail.
        void this.closeInternal("automatic", true).catch((cleanup: unknown) => {
          this.#cleanupFailures.push(cleanup);
        });
      }
      throw cause;
    }
  }

  /** The size the host draws at now: what a renderer reads, and what a resize changes. */
  #geometryKey(): string {
    const { renderWidth, renderHeight, terminalWidth, terminalHeight } =
      this.#host.snapshot.session.geometry;
    return `${renderWidth}x${renderHeight}/${terminalWidth}x${terminalHeight}`;
  }

  private async stepOnceInternal(): Promise<TerminalAppStepReceipt> {
    // A close may come between the request for a step and its turn: that ends the run, it does not fail it.
    if (this.#state !== "closing" && this.#state !== "closed") await this.start();
    if (this.#state !== "active") throw this.lifecycleCancellation("step");
    // Held back for a Ctrl+C that turned out to be none, in a read that left nothing to step over.
    if (!this.leavesFramesToSteps) await this.renderDeferredInput();
    const lifecycleGeneration = this.#lifecycleGeneration;
    const requestsBeforeRead = this.#coverage.requested;
    let read: Awaited<ReturnType<NodeTerminalHost["read"]>>;
    this.#stepReading = true;
    try {
      read = await this.#host.read();
    } catch (cause: unknown) {
      this.#deferredInputRender.reject(cause);
      throw cause;
    } finally {
      this.#stepReading = false;
    }
    const input = admitHostInput(
      this.#inputAdmissionPolicy,
      this.#host.snapshot.capabilities,
      read,
    );
    if (input.outcome !== "events") {
      await this.renderDeferredInput();
      return Object.freeze({
        events: Object.freeze([]),
        input,
        output: null,
        outcome: input.outcome,
      });
    }
    if (this.#state !== "active") {
      this.#inputEvents += input.events.length;
      this.#deferredInputRender.reject(this.lifecycleCancellation("step"));
      return Object.freeze({
        events: Object.freeze([]),
        input,
        output: null,
        outcome: "events" as const,
      });
    }
    this.#inputDispatching = true;
    let routed: readonly InputInteractionReceipt[];
    try {
      routed =
        input.nativeRouted === true
          ? (input.routedReceipts ?? [])
          : await this.routeInput(input.events, lifecycleGeneration);
    } catch (cause: unknown) {
      this.#inputDispatching = false;
      this.#deferredInputRender.reject(cause);
      throw cause;
    }
    this.#inputDispatching = false;
    this.#inputEvents += input.events.length;
    if (routed.some((event) => event.event.type === "resize")) {
      this.#frame = null;
      this.#nativeFrameId = null;
    }
    // Native-routed handlers ran inside the read: a render they requested whose renderer has
    // since started already shows their state, so an input render would be zero operations.
    const covered = this.#coverage.coveredSince(
      requestsBeforeRead,
      input.nativeRouted === true,
      routed.some((event) => event.event.type === "resize"),
      () => this.#geometryKey(),
    );
    const shouldRender = shouldRenderTerminalInput(
      this,
      routed,
      this.#deferredInputRender.pending !== undefined,
    );
    let output: NodeHostWriteReceipt | null = null;
    if (shouldRender) {
      output = await this.renderWhileReading(async () => {
        if (this.deferFrame()) return null;
        return this.#deferredInputRender.draw(() =>
          renderInputFrame(covered, routed, (reason, events) => this.renderFrame(reason, events)),
        );
      });
    }
    return Object.freeze({
      events: Object.freeze(routed),
      input,
      output,
      outcome: "events" as const,
    });
  }

  /** Renders for requests that arrived while a read routed input but left no events to render for. */
  private async renderDeferredInput(): Promise<void> {
    if (this.#deferredInputRender.pending === undefined) return;
    await this.renderWhileReading(() =>
      this.#deferredInputRender.draw(() =>
        retryAfterNativeAbort(() => this.renderFrame("refresh", [])),
      ),
    );
  }

  /**
   * Whether frames wait for a later step because a Ctrl+C may have arrived. Only a run is sure to
   * take one: a start that waited for such a frame would never get to its run.
   */
  private get leavesFramesToSteps(): boolean {
    return this.#runOperation !== null && this.#host.interruptWaiting;
  }

  /**
   * Whether a frame about to start is left to a later step instead: a Ctrl+C may be among the
   * input that has arrived, and whoever pressed it waits for the app to get there, not for frames.
   */
  private deferFrame(): boolean {
    if (this.#state !== "active" || !this.leavesFramesToSteps) return false;
    observeRejection(this.#deferredInputRender.defer());
    return true;
  }

  /**
   * Render for a step that is not reading. A frame the terminal holds back until its probe
   * replies arrive (the proof image is on screen) completes only if those replies are read, and
   * the step's own next read is the one waiting behind this render.
   */
  private renderWhileReading<Value>(render: () => Promise<Value>): Promise<Value> {
    this.#host.primeInputRead();
    return this.enqueueRender(render);
  }

  private async requestRenderOnce(): Promise<NodeHostWriteReceipt | null> {
    if (this.#requestRenderDispatchWait) {
      // Input callbacks must release their dispatch before publication takes its lease.
      await getRenderPublicationControl(this.#interaction).joinDispatches();
      this.#requestRenderDispatchWait = false;
      this.#requestRenderRerun = false;
    }
    if (this.#state !== "active") throw this.lifecycleCancellation("requestRender");
    return retryAfterNativeAbort(async () =>
      this.deferFrame() ? null : this.renderFrame("refresh", []),
    );
  }

  private requestRenderSeries(): Promise<NodeHostWriteReceipt | null> {
    return runRenderSeries({
      render: () => this.enqueueRender(() => this.requestRenderOnce()),
      owesRerun: () => this.#requestRenderRerun,
      takeRerun: () => {
        const rerun = this.#requestRenderRerun;
        this.#requestRenderRerun = false;
        return rerun;
      },
      // Retire before settlement reactions can admit a request into a finished series.
      retire: () => {
        this.#requestRenderOperation = null;
        return this.#requestRenderRerun;
      },
      resume: () => this.resumeRenderSeries(),
    });
  }

  private resumeRenderSeries(): void {
    if (this.#state !== "active") return;
    this.#requestRenderRerun = false;
    observeRejection(this.requestRender({ settleDuringInput: "acknowledge" }));
  }

  /** Serialize frame composition, publication and writes; an aborted root is rebuilt by its caller, not recorded as a failure. */
  private enqueueRender<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.#renderTail.then(operation, operation);
    this.#renderTail = queued.then(
      () => undefined,
      (cause) => void (isNativeOutputAbortCancellation(cause) || (this.#renderFailure = { cause })),
    );
    return queued;
  }

  private async routeInput(
    events: readonly InputEvent[],
    lifecycleGeneration: number,
  ): Promise<readonly InputInteractionReceipt[]> {
    const results = await rejectInteractionOnAbort(
      this.#interaction.dispatchBatchAsync(this.layout.resizes(events)),
      this.#lifecycleAbort.signal,
      () => this.lifecycleCancellation("step", lifecycleGeneration),
    );
    const routed: InputInteractionReceipt[] = [];
    for (const result of results) {
      if (!result.ok) {
        const error = new TerminalAppError(
          "SYTUI_APP_INPUT_FAILURE",
          "input events accepted by the interaction host",
          result.error.received[0] ?? result.error.code,
          result.error.remedy,
        );
        const handlerCause = getInteractionHandlerCause(result.error);
        if (handlerCause !== undefined) APP_ERROR_CAUSES.set(error, handlerCause);
        throw error;
      }
      routed.push(result.value);
    }
    return Object.freeze(routed);
  }

  private renderFrame(
    ...frame: Parameters<TerminalApp["drawFrame"]>
  ): Promise<NodeHostWriteReceipt | null> {
    return this.#frames.draw(() => this.drawFrame(...frame));
  }

  private async drawFrame(
    reason: TerminalAppRenderReason,
    events: readonly InputInteractionReceipt[],
    lifecycleGeneration = this.#lifecycleGeneration,
    presentation?: TerminalPresentation,
    focusRepaints = 1,
  ): Promise<NodeHostWriteReceipt | null> {
    this.assertLifecycle(lifecycleGeneration, renderOperation(reason));
    const context = (): TerminalAppRenderContext => {
      this.#coverage.begin(this.#geometryKey());
      return {
        events,
        height: this.layout.rows(),
        interaction: this.#interaction.snapshot,
        previousFrame: this.#frame,
        reason,
        signal: this.#lifecycleAbort.signal,
        terminalHeight: this.#host.snapshot.session.geometry.terminalHeight,
        terminalWidth: this.#host.snapshot.session.geometry.terminalWidth,
        width: this.#host.snapshot.session.geometry.renderWidth,
      };
    };
    try {
      const execution: TerminalRenderExecutionOptions = {
        callbackOwner: this,
        assertLifecycle: () => this.assertLifecycle(lifecycleGeneration, renderOperation(reason)),
        cancellation: () =>
          this.lifecycleCancellation(renderOperation(reason), lifecycleGeneration),
        onReplaceCandidate: () => {
          this.#requestRenderRerun = false;
        },
        onCommitArtifacts: (candidate) => {
          this.#sessionGeneration = candidate.artifacts.sessionGeneration;
        },
        onFocusMoved: () => (this.#focusRepaint = !presentation),
        context,
        createError: (code, expected, received, remedy) =>
          new TerminalAppError(code, expected, received, remedy),
        host: this.#host,
        interaction: this.#interaction,
        lifecycleGeneration,
        nextTransactionId: () => String(++this.#transactionNumber),
        onFrameWritten: () => {
          this.#framesWritten += 1;
        },
        onAcceptFrame: (frame, nativeFrameId) => {
          if (frame !== null) {
            this.#frame = frame;
            this.#nativeFrameId = null;
          } else {
            this.#frame = null;
            this.#nativeFrameId = nativeFrameId;
          }
        },
        reason,
        render: presentation === undefined ? this.#render : () => presentation.output,
        ...(presentation === undefined ? {} : { presentation }),
        renderCancellation: (cause, renderReason, generation) =>
          this.renderCancellation(cause, renderReason, generation),
        recordCleanupFailure: (cause) => {
          this.#cleanupFailures.push(cause);
        },
        resourceProfile: this.#resourceProfile,
        sessionGeneration: this.#sessionGeneration,
        signal: this.#lifecycleAbort.signal,
        writeNativeOnly: (transaction) =>
          writeTerminalNativeOnly(this.#host, transaction, execution.createError),
        writeFrame: (transaction) => writeAppFrame(this.#host, transaction),
      };
      const output = await trackFrame(this.#interaction, executeTerminalRender(execution));
      const repaint = this.#focusRepaint && focusRepaints > 0;
      this.#focusRepaint = false;
      // Paint the committed focus once; the bound stops a render that keeps moving focus.
      if (!repaint || this.deferFrame()) return output;
      const again = reason === "initial" ? "refresh" : reason;
      return await this.drawFrame(again, events, lifecycleGeneration, undefined, 0);
    } catch (cause: unknown) {
      const cancellation = this.renderCancellation(cause, reason, lifecycleGeneration);
      if (cancellation !== null) throw cancellation;
      throw cause;
    }
  }

  private renderCancellation(
    cause: unknown,
    reason: TerminalAppRenderReason,
    lifecycleGeneration: number,
  ): TerminalAppError | null {
    if (cause instanceof AggregateError || this.#cleanupFailures.includes(cause)) return null;
    if (isLifecycleCancellation(cause)) return cause;
    if (this.#state !== "closing" || lifecycleGeneration === this.#lifecycleGeneration) {
      return null;
    }
    const cancellation = this.lifecycleCancellation(renderOperation(reason), lifecycleGeneration);
    cancellation.cause = cause;
    return cancellation;
  }

  private queueWaitFailure(operation: string): Error | null {
    return isInteractionOperationOwner(this) || this.isInputHandlerContext()
      ? new ReentrantQueueWaitError(operation)
      : null;
  }

  private invalidState(operation: string, state: TerminalAppState): TerminalAppError {
    return new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      `a terminal app that can ${operation}`,
      state,
      "create a fresh terminal app after closing or resolving the failed app",
    );
  }

  /** A start that was held up may learn of the close only once that is over. */
  private lifecycleCancellation(operation: string, lifecycleGeneration?: number): TerminalAppError {
    const error = this.invalidState(operation, this.#state);
    const closed = this.#state === "closing" || this.#state === "closed";
    if (!closed || lifecycleGeneration === this.#lifecycleGeneration) return error;
    LIFECYCLE_CANCELLATIONS.add(error);
    if (this.#closeReason === "requested") REQUESTED_CLOSE_CANCELLATIONS.add(error);
    return error;
  }

  private assertLifecycle(generation: number, operation: string): void {
    const live = this.#state === "opening" || this.#state === "active";
    if (generation !== this.#lifecycleGeneration || !live) {
      throw this.lifecycleCancellation(operation);
    }
  }
}

export function createTerminalApp(options: TerminalAppOptions): TerminalApp {
  return new TerminalApp(options);
}

export async function runTerminalApp(options: TerminalAppOptions): Promise<TerminalAppRunReceipt> {
  return createTerminalApp(options).run();
}
