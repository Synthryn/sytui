import { SelectionPaintCoordinator } from "./selection-paint.ts";
import {
  failNativeRenderLayout,
  getPreparingRenderPublication,
  subscribeAcceptedRenderPublication,
  type RenderPublicationAttempt,
} from "./host/render-publication-private.ts";
import type { NativeInteractionRouteBridge, NativeOrchestrator } from "./host/index.ts";
import type { NativeRootCommit } from "./native-root.ts";
import {
  nativeFacadeDisposalStatus,
  setNativeFacadeDisposalStatus,
  disposeNativeFacadeFinalResources,
  disposeNativeFacadeResources,
  disposeNativeFacadeSession,
  releaseWaitingStart,
} from "./native-facade-disposal.ts";
import { detachNativeFacadeBridgeResources } from "./native-facade-detached.ts";
import {
  drainNativeFacadeAfterIdle,
  requestNativeFacadeBackgroundDrain,
} from "./native-facade-idle.ts";
import {
  flushNativeFacadePublications,
  isNativeFacadeCommitCurrent,
  registerNativeFacadeAppliedPublicationObserver,
  type NativeFacadeAppliedPublication,
} from "./native-facade-commit.ts";
import {
  publicationOwnerActive as ownerActive,
  admitRootPublicationFailure,
  isRootPublicationReady,
  acceptRootPublication,
  acceptedRootPublicationContext,
  bindRootPublication,
  recordAppliedRootPublication,
  canAbortPublicationRoot,
  preserveNativePublicationRoot,
  retireFailedPublicationSubscriptions,
  contextMatchesRoot,
  samePublicationRoot,
  type RootPublicationJoin,
  type RootPublicationContext,
} from "./native-facade-root-apply.ts";
import {
  assertNativeFacadeHealthy,
  ignoreNativeCommitAdmissionObserverError,
} from "./native-facade-error.ts";
import { abortNativeFacadeRootCommit, abortNativeRootByEpoch } from "./native-facade-root-abort.ts";
import {
  queueNativeFacadeRootCommit,
  applyQueuedNativeFacadeRootCommit,
  type NativeFacadeRootQueueOptions,
} from "./native-facade-root-queue.ts";
import {
  cancelNativeRootCorrelation,
  clearNativeTracking,
  rememberAbortedRootEpoch,
} from "./native-facade-root-support.ts";
import { startNativeFacade } from "./native-facade-start.ts";
import { nativeMouseModeRestoreConfirmed } from "./native-session-lease.ts";
import { assertNativeFacadeRuntimeHealthy } from "./native-facade-validation.ts";
import { applyNativeFacadeViewport } from "./native-facade-resize.ts";
import type { NativeFacadeRuntime } from "./native-facade-construction.ts";
import type { NativeFacadeCapabilities } from "./native-facade-capabilities.ts";
import { nativeFailure } from "./runtime/native-safe.ts";
import { StallTimer } from "./runtime/stall-timer.ts";

/** How long closing waits for the last frame before it cancels the write. */
const STALLED_DISPOSAL_MS = 500;

export class NativeFacadeOperations<State> {
  readonly #runtime: NativeFacadeRuntime<State>;
  readonly #capabilities: NativeFacadeCapabilities<State>;
  readonly #owner: object;
  readonly selectionPaint: SelectionPaintCoordinator<State>;
  #removeAppliedPublication: (() => void) | null = null;
  #removeAcceptedPublication: (() => void) | null = null;
  #publicationJoin: RootPublicationJoin | null = null;
  readonly #startGivenUp = Promise.withResolvers<void>();
  #startIsGivenUp = false;
  #acceptedPublicationContext: RootPublicationContext | null = null;
  #appliedPublicationContext: RootPublicationContext | null = null;
  #forceFullFrameAfterRootEpoch: bigint | null = null;
  #uncertainMouseModeRetryOperation: Promise<void> | null = null;

  constructor(
    runtime: NativeFacadeRuntime<State>,
    capabilities: NativeFacadeCapabilities<State>,
    owner: object,
  ) {
    this.#runtime = runtime;
    this.#capabilities = capabilities;
    this.#owner = owner;
    this.selectionPaint = new SelectionPaintCoordinator(
      runtime,
      () => this.#acceptedPublicationContext,
      () => this.#capabilities.hasSessionLease(),
    );
    try {
      this.#removeAppliedPublication = registerNativeFacadeAppliedPublicationObserver(
        runtime.pendingCommits,
        (fact) => this.receiveAppliedPublication(fact),
        (fact, error) => this.failAppliedPublication(fact, error),
        (context, applied) =>
          preserveNativePublicationRoot(
            context,
            applied,
            this.#publicationJoin,
            this.#acceptedPublicationContext,
            this.#appliedPublicationContext,
          ),
      );
      if (runtime.interaction !== undefined) {
        this.#removeAcceptedPublication = subscribeAcceptedRenderPublication(
          runtime.interaction,
          (attempt) => this.receiveAcceptedPublication(attempt),
        );
      }
      runtime.removeRootCommit = runtime.rootCommitSource.subscribe((commit) =>
        this.queueRootCommit(commit),
      );
    } catch (error: unknown) {
      retireFailedPublicationSubscriptions(
        error,
        this.#removeAcceptedPublication,
        this.#removeAppliedPublication,
      );
    }
    runtime.disposeNow = () => this.disposeNow();
  }

  async start(): Promise<void> {
    const runtime = this.#runtime;
    if (runtime.disposed) throw new Error("native facade bridge is disposed");
    if (runtime.started) {
      assertNativeFacadeRuntimeHealthy(runtime);
      return;
    }
    if (runtime.startOperation !== null) return runtime.startOperation;
    const operation = this.startFacade();
    runtime.startOperation = operation;
    try {
      await operation;
    } finally {
      if (runtime.startOperation === operation) runtime.startOperation = null;
    }
  }

  async flush(): Promise<void> {
    const runtime = this.#runtime;
    assertNativeFacadeRuntimeHealthy(runtime);
    if (!runtime.started || runtime.orchestrator === null || runtime.session === null) return;
    await runtime.mouseReporting.settled();
    await runtime.rootCommitTail;
    await runtime.orchestrator.flush();
    await runtime.rootCommitTail;
    await runtime.output.queueAndSettle();
    assertNativeFacadeRuntimeHealthy(runtime);
  }

  whenIdle(): Promise<void> {
    return this.selectionPaint.whenIdle(this.waitForNativeInputRoutes.bind(this));
  }

  forceNativeFullFrameAfterNextRoot(): void {
    if (!this.#runtime.disposed) this.#forceFullFrameAfterRootEpoch = this.#runtime.rootEpoch;
  }

  repaint(): void {
    this.#runtime.screenRepaint.request();
  }

  setMouseReporting(reporting: boolean): void {
    const runtime = this.#runtime;
    if (runtime.disposed || runtime.disposeRequested) return;
    runtime.mouseReporting.set(reporting);
  }

  resize(columns: number, rows: number): void {
    const runtime = this.#runtime;
    if (runtime.disposed) return;
    assertNativeFacadeRuntimeHealthy(runtime);
    try {
      applyNativeFacadeViewport(runtime, columns, rows);
    } catch (error: unknown) {
      this.#runtime.recordError(error);
      throw nativeFailure(error);
    }
  }

  async dispose(): Promise<void> {
    const runtime = this.#runtime;
    if (runtime.disposeOperation !== null) {
      if (
        nativeFacadeDisposalStatus(this.#owner) === "uncertain" &&
        runtime.nativeMouseModeLeaseRelease !== null
      ) {
        return this.retryUncertainMouseModeRestoration(runtime.disposeOperation);
      }
      return runtime.disposeOperation;
    }
    if (
      runtime.disposeResourcesOperation !== null &&
      nativeFacadeDisposalStatus(this.#owner) === "complete"
    ) {
      runtime.disposeOperation = runtime.disposeResourcesOperation;
      return runtime.disposeOperation;
    }
    this.selectionPaint.retire();
    setNativeFacadeDisposalStatus(this.#owner, "pending");
    runtime.started = false;
    runtime.disposeRequested = true;
    failNativeRenderLayout(
      runtime.interaction,
      new Error("native facade disposed before publication"),
    );
    this.retirePublicationObservers();
    // Once given up, the start may still wait for its frame: its session is gone.
    const start = this.#startIsGivenUp ? null : runtime.startOperation;
    const operation =
      start === null
        ? this.disposeNow()
        : this.joinStart(Promise.race([start, this.startGivenUp])).then(() => this.disposeNow());
    runtime.disposeOperation = operation;
    void operation.catch(() => {
      if (runtime.disposeOperation !== operation) return;
      if (nativeFacadeDisposalStatus(this.#owner) === "uncertain") return;
      runtime.disposeOperation = null;
      runtime.disposeResourcesOperation = null;
    });
    return operation;
  }

  /** Settles once a close has given up the start: its first frame cannot come any more. */
  get startGivenUp(): Promise<void> {
    return this.#startGivenUp.promise;
  }

  /**
   * Waits for a start that a close has overtaken, or gives it up: it ends once its first frame is
   * out, which a terminal that stopped reading never takes. The signal releases a start that waits
   * for the terminal's first answer.
   */
  async joinStart(started: Promise<void>): Promise<void> {
    if (!this.#runtime.started) releaseWaitingStart(this.#runtime.session);
    const stalledFrame = this.cancelStalledFrame(() => {
      this.#startIsGivenUp = true;
      this.#startGivenUp.resolve();
    });
    await Promise.allSettled([started]);
    stalledFrame?.cancel();
  }

  private retryUncertainMouseModeRestoration(routeOperation: Promise<void>): Promise<void> {
    if (this.#uncertainMouseModeRetryOperation !== null) {
      return this.#uncertainMouseModeRetryOperation;
    }
    const releaseMouseMode = this.#runtime.nativeMouseModeLeaseRelease;
    if (releaseMouseMode === null) return routeOperation;
    const operation = releaseMouseMode().then(() => routeOperation);
    this.#uncertainMouseModeRetryOperation = operation;
    const clear = (): undefined => {
      if (this.#uncertainMouseModeRetryOperation === operation) {
        this.#uncertainMouseModeRetryOperation = null;
      }
    };
    void operation.then(clear, clear);
    return operation;
  }

  private async startFacade(): Promise<void> {
    const runtime = this.#runtime;
    return startNativeFacade({
      source: runtime.source,
      sourceBoundary: runtime.sourceBoundary,
      viewport: runtime.viewport,
      committedViewport: runtime.committedViewport,
      committedViewportEpoch: () => runtime.committedViewportEpoch,
      committedRootCommit: () => runtime.committedRootCommit,
      preparedRootCommit: () => runtime.preparedRootCommit,
      rootCommitSource: runtime.rootCommitSource,
      rootEpoch: () => runtime.rootEpoch,
      routeGeneration: runtime.routeGeneration,
      nativeRootEpoch: () => runtime.nativeRootEpoch,
      nativeViewportEpoch: () => runtime.nativeViewportEpoch,
      setNativeRootEpoch: (epoch) => (runtime.nativeRootEpoch = epoch),
      setNativeViewportEpoch: (epoch) => (runtime.nativeViewportEpoch = epoch),
      interaction: runtime.interaction,
      selection: runtime.selection,
      theme: runtime.theme,
      styleEnvironment: runtime.styleEnvironment,
      sessionFactory: () => runtime.session ?? runtime.sessionFactory(),
      sessionOwnership: runtime.sessionOwnership,
      onSessionLease: runtime.onSessionLease,
      onSessionLeaseFailure: runtime.onSessionLeaseFailure,
      nativeOutputOwnership: runtime.nativeOutputOwnership,
      nativeOutputAuthority: runtime.nativeOutputAuthority,
      onOutput: runtime.onOutput,
      onNativeOutputReady: runtime.onNativeOutputReady,
      output: runtime.output,
      outputContext: runtime.outputContext,
      nativeInputCallbacks: runtime.nativeInputCallbacks,
      inputIngressHost: runtime.inputIngressHost,
      pendingCommitQueue: runtime.pendingCommitQueue,
      pendingCommits: runtime.pendingCommits,
      nativeRecovery: runtime.nativeRecovery,
      abortedRecovery: runtime.abortedRecovery,
      abortedRootEpochs: runtime.abortedRootEpochs,
      pendingNativePublications: runtime.pendingNativePublications,
      onNativeRootAborted: runtime.onNativeRootAborted,
      onNativeOutputCorrelation: runtime.onNativeOutputCorrelation,
      onAcceptedAppliedCommit: runtime.onAcceptedAppliedCommit,
      onAcceptedMotionCommit: runtime.onAcceptedMotionCommit,
      onNativeWake: runtime.onNativeWake,
      cancelledCorrelations: runtime.cancelledNativeRootCorrelations,
      getNativeCommitAuthority: () => this.#capabilities.nativeCommitAuthority(),
      abortStaleRoot: (epoch) =>
        abortNativeRootByEpoch(runtime, epoch, (root) => this.abortRootCommit(root)),
      forceFullFrameAfterNextRoot: () => this.forceNativeFullFrameAfterNextRoot(),
      resizeNativeInput: runtime.resizeNativeInput,
      isStarting: () => runtime.startOperation !== null,
      isDisposed: () => runtime.disposed,
      getFailure: () => runtime.failure,
      getNativeReconciler: () => runtime.nativeReconciler,
      getNativeRouteBridge: () => runtime.nativeRouteBridge,
      recoverableOutputFailure: () => runtime.recoverableOutputFailure,
      clearRecoverableOutputFailure: () => {
        if (runtime.lastError === runtime.recoverableOutputFailure) runtime.lastError = null;
        runtime.recoverableOutputFailure = null;
      },
      setLastNativeCommit: (commit) => this.#capabilities.setLastNativeCommit(commit),
      setSessionLease: (release, session) => this.#capabilities.setSessionLease(release, session),
      hasSessionLease: () => this.#capabilities.hasSessionLease(),
      setNativePointerInputAdmission: (admitted, suppressHostParsedPointers) =>
        runtime.setNativePointerInputAdmission(admitted, suppressHostParsedPointers),
      setNativeMouseModeLeaseRelease: (release) => {
        runtime.nativeMouseModeLeaseRelease = release;
      },
      mouseReporting: runtime.mouseReporting,
      setNativeRouteBridge: (bridge) => (runtime.nativeRouteBridge = bridge),
      setNativeReconciler: (reconciler) => (runtime.nativeReconciler = reconciler),
      setOrchestrator: (orchestrator) => (runtime.orchestrator = orchestrator),
      setRemoveInputIngress: (remove) => (runtime.removeInputIngress = remove),
      requestReconcile: (source) => runtime.notifySourceCommit?.(source),
      recordError: (error) => this.#runtime.recordError(error),
      recordRecoverableOutputError: (error) => this.#runtime.recordRecoverableOutputError(error),
      disposeNow: () => this.disposeNow(),
      disposeRequested: () => runtime.disposeRequested,
      takeTerminalDisposalPending: () => {
        const pending = runtime.terminalDisposalPending;
        runtime.terminalDisposalPending = false;
        return pending;
      },
      markTerminalDisposalPending: () => (runtime.terminalDisposalPending = true),
      setStarted: (started) => (runtime.started = started),
    });
  }

  private disposeNow(): Promise<void> {
    const runtime = this.#runtime;
    if (runtime.disposeResourcesOperation !== null) return runtime.disposeResourcesOperation;
    runtime.disposed = true;
    this.retirePublicationObservers();
    const operation = this.disposeResources().catch((error: unknown) =>
      ignoreNativeCommitAdmissionObserverError(error, runtime.failure),
    );
    runtime.disposeResourcesOperation = operation;
    void operation.then(
      () => {
        this.#publicationJoin = null;
        const status = nativeFacadeDisposalStatus(this.#owner);
        if (status === "idle" || status === "pending") {
          setNativeFacadeDisposalStatus(this.#owner, "complete");
        }
        return undefined;
      },
      () => {
        if (runtime.disposeResourcesOperation === operation)
          runtime.disposeResourcesOperation = null;
        if (nativeFacadeDisposalStatus(this.#owner) === "pending") {
          setNativeFacadeDisposalStatus(this.#owner, "failed");
        }
      },
    );
    return operation;
  }

  private disposeResources(): Promise<void> {
    const runtime = this.#runtime;
    runtime.disposing = true;
    runtime.screenRepaint.close();
    runtime.stopAttachSignal?.();
    runtime.nativeInputCallbacks.cancelDeferredRoutes(new Error("native facade bridge disposed"));
    const releaseNativeMouseModeLease = runtime.nativeMouseModeLeaseRelease;
    const nativeRouteBridge = runtime.nativeRouteBridge;
    const preparedRoot = runtime.preparedRootCommit;
    const orchestrator = runtime.orchestrator;
    const stalledFrame = this.cancelStalledFrame();
    return disposeNativeFacadeResources({
      abortPreparedRoot:
        preparedRoot === null
          ? undefined
          : () => {
              rememberAbortedRootEpoch(runtime.abortedRootEpochs, preparedRoot.epoch);
              return Promise.resolve().then(() =>
                cancelNativeRootCorrelation(
                  runtime.onNativeRootAborted,
                  preparedRoot,
                  runtime.cancelledNativeRootCorrelations,
                ),
              );
            },
      clearPendingState: () => {
        runtime.backgroundPending = false;
        runtime.pendingRootCommit = runtime.preparedRootCommit = runtime.committedRootCommit = null;
        // Cleared without restore: teardown discards the whole native session, so nothing is owed to a later frame.
        runtime.pendingCommitQueue.length = runtime.pendingNativePublications.length = 0;
        clearNativeTracking(
          runtime.pendingCommits,
          runtime.nativeRecovery,
          runtime.abortedRecovery,
        );
        runtime.removeRootCommit?.();
        runtime.removeRootCommit = null;
        runtime.removeInputIngress?.();
        runtime.removeInputIngress = null;
      },
      detachDisposeResources: () =>
        nativeRouteBridge === null
          ? Promise.resolve()
          : this.detachDisposeResources(nativeRouteBridge),
      disposeFinalResources: (failures) =>
        disposeNativeFacadeFinalResources(
          {
            clearFinalState: () => {
              this.#acceptedPublicationContext = this.#appliedPublicationContext = null;
              runtime.nativeRouteBridge = null;
              runtime.inputAdmissions.length = runtime.pendingCommitQueue.length = 0;
              clearNativeTracking(
                runtime.pendingCommits,
                runtime.nativeRecovery,
                runtime.abortedRecovery,
              );
              runtime.pendingNativePublications.length = 0;
              runtime.output.clear();
              this.#capabilities.setLastNativeCommit(null);
              if (runtime.sessionOwnership === "caller") runtime.session = null;
            },
            reconciler: runtime.nativeReconciler,
            orchestrator,
            currentOrchestrator: () => runtime.orchestrator,
            disposeReconciler: (reconciler) => reconciler.dispose(),
            clearReconcilerIfCurrent: (reconciler) => {
              if (runtime.nativeReconciler === reconciler) runtime.nativeReconciler = null;
            },
            session: runtime.sessionOwnership === "app" ? runtime.session : null,
            disposeSession: disposeNativeFacadeSession,
            releaseSessionLease: () => this.#capabilities.releaseSessionLease(),
            clearSessionIfCurrent: (session) => {
              if (runtime.session === session) {
                if (nativeMouseModeRestoreConfirmed(runtime.session)) {
                  runtime.nativeMouseModeLeaseRelease = null;
                }
                runtime.session = null;
              }
            },
            recordError: (error) => this.#runtime.recordError(error),
          },
          failures,
        ),
      disposeOrchestrator: async () => {
        if (orchestrator !== null) {
          await orchestrator.disposeAsync();
          if (runtime.orchestrator === orchestrator) runtime.orchestrator = null;
        } else {
          runtime.sourceBoundary.dispose();
        }
      },
      inputIngressHost: runtime.inputIngressHost,
      onError: (error: unknown) => this.#runtime.recordError(error),
      outputFailure: () => runtime.output.failure,
      outputTail: () => runtime.output.tail,
      ...(releaseNativeMouseModeLease === null
        ? {}
        : {
            releaseNativeMouseModeLease: async () => {
              await releaseNativeMouseModeLease();
              if (runtime.nativeMouseModeLeaseRelease === releaseNativeMouseModeLease) {
                runtime.nativeMouseModeLeaseRelease = null;
              }
            },
          }),
      rejectPendingNativeInput: () =>
        this.#runtime.rejectPendingNativeInput(new Error("native facade bridge is disposing")),
      routeBridge: nativeRouteBridge,
      onDisposalComplete: () => setNativeFacadeDisposalStatus(this.#owner, "complete"),
      onDisposalFailed: () => setNativeFacadeDisposalStatus(this.#owner, "failed"),
      onRouteUnsettled: () => setNativeFacadeDisposalStatus(this.#owner, "uncertain"),
      setStarted: (started) => {
        runtime.started = started;
      },
      tails: [
        () => runtime.rootCommitTail,
        () => runtime.backgroundTail,
        () => runtime.output.tail,
      ],
    }).finally(() => stalledFrame?.cancel());
  }

  /**
   * Disposal waits for the last frame, and a terminal that stopped reading never takes it.
   * Disposing the session cancels that write, and the frame then never reports completion.
   */
  private cancelStalledFrame(onCancelled?: () => void): StallTimer | null {
    const runtime = this.#runtime;
    const session = runtime.sessionOwnership === "app" ? runtime.session : null;
    if (session === null) return null;
    const stalled = new StallTimer(STALLED_DISPOSAL_MS, () => {
      runtime.output.abandon();
      void disposeNativeFacadeSession(session, (error) => runtime.recordError(error)).then(() => {
        runtime.orchestrator?.settleDisposedSession();
        onCancelled?.();
        return undefined;
      });
    });
    runtime.output.watch(() => stalled.moved());
    return stalled;
  }

  private detachDisposeResources(nativeRouteBridge: NativeInteractionRouteBridge): Promise<void> {
    const runtime = this.#runtime;
    if (runtime.detachedDisposeOperation !== null) return runtime.detachedDisposeOperation;
    const orchestrator = runtime.orchestrator;
    const nativeReconciler = runtime.nativeReconciler;
    const session = runtime.session;
    const operation = detachNativeFacadeBridgeResources({
      routeBridge: nativeRouteBridge,
      orchestrator,
      reconciler: nativeReconciler,
      session: runtime.sessionOwnership === "app" ? session : null,
      disposeSource: () => runtime.sourceBoundary.dispose(),
      onError: (error: unknown) => this.#runtime.recordError(error),
      onFailure: (routeSettled) =>
        setNativeFacadeDisposalStatus(this.#owner, routeSettled ? "failed" : "uncertain"),
      onRouteSettled: (error: unknown) => {
        if (error !== null) this.#runtime.recordError(error);
      },
      onStatus: (status) => {
        const completed = status === "complete" && runtime.nativeMouseModeLeaseRelease === null;
        const finalStatus = status === "complete" && !completed ? "failed" : status;
        setNativeFacadeDisposalStatus(this.#owner, finalStatus);
        if (finalStatus === "complete") {
          this.#capabilities.releaseSessionLease();
          runtime.disposeOperation = Promise.resolve();
          runtime.disposeResourcesOperation = Promise.resolve();
          if (runtime.orchestrator === orchestrator) runtime.orchestrator = null;
          if (runtime.nativeReconciler === nativeReconciler) runtime.nativeReconciler = null;
          if (runtime.session === session) runtime.session = null;
        } else {
          runtime.disposeOperation = null;
          runtime.disposeResourcesOperation = null;
        }
      },
      clearOrchestratorIfCurrent: (current) => {
        if (runtime.orchestrator === current) runtime.orchestrator = null;
      },
      clearReconcilerIfCurrent: (current) => {
        if (runtime.nativeReconciler === current) runtime.nativeReconciler = null;
      },
      clearSessionIfCurrent: (current) => {
        if (runtime.session === current) {
          if (nativeMouseModeRestoreConfirmed(runtime.session)) {
            runtime.nativeMouseModeLeaseRelease = null;
          }
          runtime.session = null;
        }
        this.#capabilities.releaseSessionLease();
      },
      release: () => {
        this.retirePublicationObservers();
        this.#acceptedPublicationContext = this.#appliedPublicationContext = null;
        if (runtime.nativeRouteBridge === nativeRouteBridge) runtime.nativeRouteBridge = null;
        if (runtime.nativeReconciler === nativeReconciler) runtime.nativeReconciler = null;
        if (runtime.session === session) runtime.session = null;
        runtime.inputAdmissions.length = runtime.pendingCommitQueue.length = 0;
        clearNativeTracking(
          runtime.pendingCommits,
          runtime.nativeRecovery,
          runtime.abortedRecovery,
        );
        const preparedRoot = runtime.preparedRootCommit;
        if (preparedRoot !== null) {
          rememberAbortedRootEpoch(runtime.abortedRootEpochs, preparedRoot.epoch);
          cancelNativeRootCorrelation(
            runtime.onNativeRootAborted,
            preparedRoot,
            runtime.cancelledNativeRootCorrelations,
          );
        }
        runtime.preparedRootCommit = runtime.committedRootCommit = null;
        runtime.pendingNativePublications.length = 0;
        runtime.output.clear();
        runtime.nativeInputCallbacks.cancelDeferredRoutes(
          new Error("native input publication was invalidated"),
        );
        this.#capabilities.setLastNativeCommit(null);
        runtime.started = false;
      },
    });
    runtime.detachedDisposeOperation = operation;
    return operation;
  }

  private queueRootCommit(commit: NativeRootCommit): void {
    const runtime = this.#runtime;
    if (!ownerActive(runtime)) return;
    if (commit.phase === "prepared" && runtime.interaction !== undefined) {
      const attempt = getPreparingRenderPublication(runtime.interaction);
      if (attempt !== null)
        this.#publicationJoin = bindRootPublication(attempt, commit, this.#publicationJoin);
    }
    const join = this.#publicationJoin;
    if (commit.phase === "committed" && join !== null && samePublicationRoot(commit, join.prepared))
      join.committed = commit;
    queueNativeFacadeRootCommit(commit, this.rootQueueOptions());
    const forceAfter = this.#forceFullFrameAfterRootEpoch;
    // Apply the invalidation to the first generation rendered after resume.
    if (
      !runtime.disposed &&
      forceAfter !== null &&
      commit.phase !== "aborted" &&
      commit.epoch > forceAfter &&
      runtime.nativeReconciler !== null
    ) {
      this.#forceFullFrameAfterRootEpoch = null;
      runtime.nativeReconciler.forceNativeFullFrame();
    }
  }

  private rootQueueOptions(): NativeFacadeRootQueueOptions {
    const runtime = this.#runtime;
    return {
      publicationReady: (root) =>
        isRootPublicationReady(root, this.#publicationJoin, ownerActive(this.#runtime)),
      abort: (nextCommit) => this.abortRootCommit(nextCommit),
      abortedRootEpochs: runtime.abortedRootEpochs,
      appliedRootEpoch: () => runtime.appliedRootEpoch,
      committedRootEpoch: () => runtime.committedRootEpoch,
      committedViewport: runtime.committedViewport,
      committedViewportEpoch: () => runtime.committedViewportEpoch,
      currentAuthority: () => this.#capabilities.nativeCommitAuthority(),
      getLastNativeCommit: () => runtime.lastNativeCommit,
      getNativeRouteBridge: () => runtime.nativeRouteBridge,
      getOrchestrator: () => runtime.orchestrator,
      getPendingRootCommit: () => runtime.pendingRootCommit,
      getPreparedRootCommit: () => runtime.preparedRootCommit,
      getRootCommitScheduled: () => runtime.rootCommitScheduled,
      getRootEpoch: () => runtime.rootEpoch,
      getViewportEpoch: () => runtime.viewportEpoch,
      interaction: runtime.interaction,
      isDisposed: () => !ownerActive(runtime),
      notifySourceCommit: (source) => runtime.notifySourceCommit?.(source),
      onNativeRootAborted: runtime.onNativeRootAborted,
      onNativeRootPrepared: runtime.onNativeRootPrepared,
      cancelledCorrelations: runtime.cancelledNativeRootCorrelations,
      pendingCommitQueue: runtime.pendingCommitQueue,
      pendingNativePublications: runtime.pendingNativePublications,
      recordError: (error) => this.#runtime.recordError(error),
      removeNativeOutputRootEpoch: (rootEpoch) => runtime.output.removeRootEpoch(rootEpoch),
      requestBackgroundDrain: () => this.requestBackgroundDrain(),
      setAppliedRootEpoch: (epoch) => void (runtime.appliedRootEpoch = epoch),
      setCommittedRootEpoch: (epoch) => void (runtime.committedRootEpoch = epoch),
      setCommittedRootCommit: (nextCommit) => void (runtime.committedRootCommit = nextCommit),
      setCommittedViewportEpoch: (epoch) => void (runtime.committedViewportEpoch = epoch),
      setLastNativeCommit: (nextCommit) => this.#capabilities.setLastNativeCommit(nextCommit),
      setNativeRootEpoch: (epoch) => void (runtime.nativeRootEpoch = epoch),
      setNativeViewportEpoch: (epoch) => void (runtime.nativeViewportEpoch = epoch),
      setPendingRootCommit: (nextCommit) => void (runtime.pendingRootCommit = nextCommit),
      setPreparedRootCommit: (nextCommit) => void (runtime.preparedRootCommit = nextCommit),
      setRootCommitScheduled: (scheduled) => void (runtime.rootCommitScheduled = scheduled),
      setRootCommitTail: (tail) => void (runtime.rootCommitTail = tail),
      setRootEpoch: (epoch) => void (runtime.rootEpoch = epoch),
      viewport: runtime.viewport,
    };
  }

  private abortRootCommit(commit: NativeRootCommit): void {
    const runtime = this.#runtime;
    if (
      !canAbortPublicationRoot(
        commit,
        this.#publicationJoin,
        this.#acceptedPublicationContext,
        this.#appliedPublicationContext,
        [runtime.preparedRootCommit, runtime.pendingRootCommit, runtime.committedRootCommit],
        runtime.interaction !== undefined,
      )
    )
      return;
    const join = this.#publicationJoin;
    if (join !== null && samePublicationRoot(commit, join.prepared)) this.#publicationJoin = null;
    runtime.nativeInputCallbacks.withdrawRoot(String(commit.epoch));
    abortNativeFacadeRootCommit(commit, {
      matchesContext: (context) => contextMatchesRoot(context, commit),
      invalidateAuthority: () => {
        const applied = this.#appliedPublicationContext;
        if (applied === null) return this.#acceptedPublicationContext === null;
        if (!samePublicationRoot(applied.root, commit)) return false;
        this.#appliedPublicationContext = null;
        return true;
      },
      abortedRootEpochs: runtime.abortedRootEpochs,
      output: runtime.output,
      onNativeRootAborted: runtime.onNativeRootAborted,
      cancelledCorrelations: runtime.cancelledNativeRootCorrelations,
      pendingCommitQueue: runtime.pendingCommitQueue,
      pendingPublications: runtime.pendingNativePublications,
      pendingCommits: runtime.pendingCommits,
      nativeRecoveryTransactions: runtime.nativeRecovery,
      abortedRecoveryTransactions: runtime.abortedRecovery,
      getLastNativeCommit: () => runtime.lastNativeCommit,
      setLastNativeCommit: (lastNativeCommit) =>
        this.#capabilities.setLastNativeCommit(lastNativeCommit),
      setNativeRootEpoch: (epoch) => (runtime.nativeRootEpoch = epoch),
      setNativeViewportEpoch: (epoch) => (runtime.nativeViewportEpoch = epoch),
      getPreparedRootCommit: () => runtime.preparedRootCommit,
      setPreparedRootCommit: (preparedRootCommit) =>
        void (runtime.preparedRootCommit = preparedRootCommit),
      getPendingRootCommit: () => runtime.pendingRootCommit,
      setPendingRootCommit: (pendingRootCommit) => (runtime.pendingRootCommit = pendingRootCommit),
      getRootEpoch: () => runtime.rootEpoch,
      setRootEpoch: (epoch) => (runtime.rootEpoch = epoch),
      getCommittedRootCommit: () => runtime.committedRootCommit,
      hasOrchestrator: () => runtime.orchestrator !== null,
      notifySourceCommit: (source) => runtime.notifySourceCommit?.(source),
      requestBackgroundDrain: () => this.requestBackgroundDrain(),
    });
  }

  private receiveAcceptedPublication(attempt: RenderPublicationAttempt): void {
    if (!ownerActive(this.#runtime)) return;
    if (this.selectionPaint.accepts(attempt)) return;
    this.promotePublication(acceptRootPublication(this.#publicationJoin, attempt));
  }

  private receiveAppliedPublication(fact: NativeFacadeAppliedPublication): void {
    if (!ownerActive(this.#runtime)) return;
    const join = this.#publicationJoin;
    if (join === null || !contextMatchesRoot(fact.context, join.prepared)) return;
    if (
      !isNativeFacadeCommitCurrent(
        { context: fact.context },
        this.#capabilities.nativeCommitAuthority(),
      )
    )
      return;
    if (!recordAppliedRootPublication(join, fact)) return;
    this.#appliedPublicationContext = { attempt: join.attempt, root: join.prepared, fact };
    this.promotePublication(join);
  }

  private promotePublication(join: RootPublicationJoin): void {
    if (this.#publicationJoin !== join || !ownerActive(this.#runtime)) return;
    const accepted = acceptedRootPublicationContext(
      join,
      this.#capabilities.nativeCommitAuthority(),
    );
    if (accepted === null || join.committed === null) return;
    if (this.#acceptedPublicationContext?.fact === accepted.fact) return;
    this.#acceptedPublicationContext = accepted;
    this.selectionPaint.acceptedRoot();
    applyQueuedNativeFacadeRootCommit(join.committed, this.rootQueueOptions());
  }

  private failAppliedPublication(fact: NativeFacadeAppliedPublication, error: unknown): void {
    if (!ownerActive(this.#runtime)) return;
    if (
      !admitRootPublicationFailure(
        this.#runtime.interaction,
        this.#appliedPublicationContext,
        fact,
        this.#publicationJoin,
        this.#acceptedPublicationContext,
      )
    )
      return;
    this.#runtime.recordError(error);
  }

  private retirePublicationObservers(): void {
    const removeApplied = this.#removeAppliedPublication;
    const removeAccepted = this.#removeAcceptedPublication;
    this.#removeAppliedPublication = this.#removeAcceptedPublication = null;
    removeApplied?.();
    removeAccepted?.();
  }

  private drainAfterNativeIdle(): Promise<void> {
    const runtime = this.#runtime;
    return drainNativeFacadeAfterIdle({
      orchestrator: runtime.orchestrator,
      disposed: () => runtime.disposed,
      queueOutput: () => runtime.output.queueAndSettle(),
      flushPublications: () =>
        flushNativeFacadePublications(
          runtime.nativeRouteBridge,
          runtime.interaction,
          runtime.pendingNativePublications,
          runtime.committedRootEpoch,
          (evidence) => this.#capabilities.setLastNativeCommit(evidence),
          () => this.#capabilities.nativeCommitAuthority(),
          (error) => this.#runtime.recordError(error),
        ),
      assertHealthy: () =>
        assertNativeFacadeHealthy(runtime.failure, runtime.orchestrator?.lastError),
      recordError: (error) => this.#runtime.recordError(error),
    });
  }

  private async waitForNativeInputRoutes(orchestrator: NativeOrchestrator): Promise<void> {
    const runtime = this.#runtime;
    do {
      await orchestrator.whenIdle();
      await runtime.rootCommitTail;
      await runtime.nativeInputCallbacks.whenRoutesIdle();
      await orchestrator.whenIdle();
      await runtime.rootCommitTail;
    } while (runtime.nativeInputCallbacks.hasDeferredRoutes());
  }

  private requestBackgroundDrain(): void {
    const runtime = this.#runtime;
    requestNativeFacadeBackgroundDrain({
      disposed: () => runtime.disposed,
      pending: () => runtime.backgroundPending,
      setPending: (pending) => (runtime.backgroundPending = pending),
      running: () => runtime.backgroundRunning,
      setRunning: (running) => (runtime.backgroundRunning = running),
      drain: () => this.drainAfterNativeIdle(),
      setTail: (tail) => void (runtime.backgroundTail = tail),
      recordError: (error) => this.#runtime.recordError(error),
    });
  }
}
