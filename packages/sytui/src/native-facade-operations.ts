import {
  getPreparingRenderPublication,
  subscribeAcceptedRenderPublication,
  type RenderPublicationAttempt,
} from "@sytui/host-node/_private/render-publication";
import { NativeInputIdleError } from "@sytui/host-node/_private/native-input-publication";
import type {
  NativeInteractionRouteBridge,
  NativeOrchestrator,
  NativeSessionHandle,
} from "@sytui/host-node";
import type { NativeRootCommit } from "./native-root.ts";
import { nativeError } from "./native-output-boundary.ts";
import {
  nativeFacadeDisposalStatus,
  setNativeFacadeDisposalStatus,
  disposeNativeFacadeFinalResources,
  disposeNativeFacadeResources,
  disposeNativeFacadeSession,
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
  isAcceptedPublicationRoot,
  isAcceptedPublicationContext,
  contextMatchesRoot,
  samePublicationRoot,
  type RootPublicationJoin,
  type RootPublicationContext,
} from "./native-facade-root-apply.ts";
import {
  assertNativeFacadeHealthy,
  ignoreNativeCommitAdmissionObserverError,
} from "./native-facade-error.ts";
import { abortNativeFacadeRootCommit } from "./native-facade-root-abort.ts";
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
import { assertNativeFacadeRuntimeHealthy } from "./native-facade-validation.ts";
import type { NativeFacadeRuntime } from "./native-facade-construction.ts";
import type { NativeFacadeCapabilities } from "./native-facade-capabilities.ts";

/** Owns native facade startup, scheduling, root commits, and disposal. */
export class NativeFacadeOperations<State> {
  readonly #runtime: NativeFacadeRuntime<State>;
  readonly #capabilities: NativeFacadeCapabilities<State>;
  readonly #owner: object;
  #removeAppliedPublication: (() => void) | null = null;
  #removeAcceptedPublication: (() => void) | null = null;
  #publicationJoin: RootPublicationJoin | null = null;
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
    try {
      this.#removeAppliedPublication = registerNativeFacadeAppliedPublicationObserver(
        runtime.pendingCommits,
        (fact) => this.receiveAppliedPublication(fact),
        (fact, error) => this.failAppliedPublication(fact, error),
        (context, applied) =>
          isAcceptedPublicationContext(
            context,
            this.#publicationJoin,
            this.#acceptedPublicationContext,
            applied,
          ),
      );
      if (runtime.interaction !== undefined && runtime.rootCommitSource !== undefined) {
        this.#removeAcceptedPublication = subscribeAcceptedRenderPublication(
          runtime.interaction,
          (attempt) => this.receiveAcceptedPublication(attempt),
        );
      }
      runtime.removeRootCommit =
        runtime.rootCommitSource?.subscribe((commit) => this.queueRootCommit(commit)) ?? null;
    } catch (error: unknown) {
      const failures = [error];
      for (const remove of [this.#removeAcceptedPublication, this.#removeAppliedPublication]) {
        try {
          remove?.();
        } catch (cleanupError: unknown) {
          if (!failures.includes(cleanupError)) failures.push(cleanupError);
        }
      }
      if (failures.length > 1)
        throw new AggregateError(failures, "native publication subscription failed", {
          cause: error,
        });
      throw error;
    }
    runtime.requestBackgroundDrain = () => this.requestBackgroundDrain();
    runtime.queueRootCommit = (commit) => this.queueRootCommit(commit);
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
    await runtime.rootCommitTail;
    await runtime.orchestrator.flush();
    await runtime.rootCommitTail;
    await runtime.output.queueAndSettle();
    assertNativeFacadeRuntimeHealthy(runtime);
  }

  async whenIdle(): Promise<void> {
    const runtime = this.#runtime;
    if (runtime.nativeInputCallbacks.isCurrentRoute()) throw new NativeInputIdleError();
    assertNativeFacadeRuntimeHealthy(runtime);
    await runtime.rootCommitTail;
    const orchestrator = runtime.orchestrator;
    if (orchestrator !== null) {
      await this.waitForNativeInputRoutes(orchestrator);
      await runtime.rootCommitTail;
      await runtime.output.queueAndSettle();
    }
    assertNativeFacadeRuntimeHealthy(runtime);
  }

  forceNativeFullFrameAfterNextRoot(): void {
    const runtime = this.#runtime;
    if (runtime.disposed) return;
    this.#forceFullFrameAfterRootEpoch = runtime.rootEpoch;
  }

  resize(columns: number, rows: number): void {
    const runtime = this.#runtime;
    if (runtime.disposed) return;
    assertNativeFacadeRuntimeHealthy(runtime);
    if (runtime.viewport.columns === columns && runtime.viewport.rows === rows) return;
    try {
      Object.assign(runtime.viewport, { columns, rows });
      runtime.viewportEpoch += 1n;
      if (runtime.rootCommitSource === undefined) runtime.orchestrator?.resize(columns, rows);
      else if (!runtime.started) Object.assign(runtime.committedViewport, { columns, rows });
    } catch (error: unknown) {
      this.recordError(error);
      throw nativeError(error);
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
    setNativeFacadeDisposalStatus(this.#owner, "pending");
    runtime.started = false;
    runtime.disposeRequested = true;
    this.retirePublicationObservers();
    const startOperation = runtime.startOperation;
    const operation =
      startOperation === null
        ? this.disposeNow()
        : startOperation.then(
            () => this.disposeNow(),
            () => this.disposeNow(),
          );
    runtime.disposeOperation = operation;
    void operation.then(
      () => undefined,
      () => {
        if (runtime.disposeOperation !== operation) return;
        if (nativeFacadeDisposalStatus(this.#owner) === "uncertain") return;
        runtime.disposeOperation = null;
        runtime.disposeResourcesOperation = null;
      },
    );
    return operation;
  }

  private retryUncertainMouseModeRestoration(routeOperation: Promise<void>): Promise<void> {
    if (this.#uncertainMouseModeRetryOperation !== null) {
      return this.#uncertainMouseModeRetryOperation;
    }
    const releaseMouseMode = this.#runtime.nativeMouseModeLeaseRelease;
    if (releaseMouseMode === null) return routeOperation;
    const operation = releaseMouseMode().then(() => routeOperation);
    this.#uncertainMouseModeRetryOperation = operation;
    void operation.then(
      () => {
        if (this.#uncertainMouseModeRetryOperation === operation) {
          this.#uncertainMouseModeRetryOperation = null;
        }
        return undefined;
      },
      () => {
        if (this.#uncertainMouseModeRetryOperation === operation) {
          this.#uncertainMouseModeRetryOperation = null;
        }
        return undefined;
      },
    );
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
      rootProvider: runtime.rootProvider,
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
      cancelledCorrelations: runtime.cancelledNativeRootCorrelations,
      getNativeCommitAuthority: () => this.#capabilities.nativeCommitAuthority(),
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
      setReconciler: (reconciler) => (runtime.reconciler = reconciler),
      setNativeRouteBridge: (bridge) => (runtime.nativeRouteBridge = bridge),
      setNativeReconciler: (reconciler) => (runtime.nativeReconciler = reconciler),
      setOrchestrator: (orchestrator) => (runtime.orchestrator = orchestrator),
      setRemoveInputIngress: (remove) => (runtime.removeInputIngress = remove),
      requestReconcile: (source) => runtime.notifySourceCommit?.(source),
      recordError: (error) => this.recordError(error),
      recordRecoverableOutputError: (error) => this.recordRecoverableOutputError(error),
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
    runtime.nativeInputCallbacks.cancelDeferredRoutes(new Error("native facade bridge disposed"));
    const releaseNativeMouseModeLease = runtime.nativeMouseModeLeaseRelease;
    const nativeRouteBridge = runtime.nativeRouteBridge;
    const preparedRoot = runtime.preparedRootCommit;
    const orchestrator = runtime.orchestrator;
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
            reconciler: runtime.nativeReconciler ?? runtime.reconciler,
            orchestrator,
            currentOrchestrator: () => runtime.orchestrator,
            disposeReconciler: (reconciler) => reconciler.dispose(),
            clearReconcilerIfCurrent: (reconciler) => {
              if (runtime.nativeReconciler === reconciler) runtime.nativeReconciler = null;
              if (runtime.reconciler === reconciler || runtime.nativeReconciler === null) {
                runtime.reconciler = null;
              }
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
            recordError: (error) => this.recordError(error),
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
      onError: (error: unknown) => this.recordError(error),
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
        this.rejectPendingNativeInput(new Error("native facade bridge is disposing")),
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
    });
  }

  private detachDisposeResources(nativeRouteBridge: NativeInteractionRouteBridge): Promise<void> {
    const runtime = this.#runtime;
    if (runtime.detachedDisposeOperation !== null) return runtime.detachedDisposeOperation;
    const orchestrator = runtime.orchestrator;
    const nativeReconciler = runtime.nativeReconciler;
    const reconciler = runtime.reconciler;
    const session = runtime.session;
    const operation = detachNativeFacadeBridgeResources({
      routeBridge: nativeRouteBridge,
      orchestrator,
      reconciler: nativeReconciler ?? reconciler,
      session: runtime.sessionOwnership === "app" ? session : null,
      disposeSource: () => runtime.sourceBoundary.dispose(),
      onError: (error: unknown) => this.recordError(error),
      onFailure: (routeSettled) =>
        setNativeFacadeDisposalStatus(this.#owner, routeSettled ? "failed" : "uncertain"),
      onRouteSettled: (error: unknown) => {
        if (error !== null) this.recordError(error);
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
          if (runtime.reconciler === reconciler) runtime.reconciler = null;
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
        if (runtime.reconciler === current) runtime.reconciler = null;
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
        if (runtime.reconciler === reconciler) runtime.reconciler = null;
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
        this.#capabilities.setLastNativeCommit(null);
        runtime.started = false;
      },
    });
    runtime.detachedDisposeOperation = operation;
    return operation;
  }

  private queueRootCommit(commit: NativeRootCommit): void {
    const runtime = this.#runtime;
    if (runtime.disposeRequested || runtime.disposed || runtime.disposing) return;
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
        isRootPublicationReady(
          root,
          this.#publicationJoin,
          this.#removeAcceptedPublication === null,
          ownerActive(this.#runtime),
        ),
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
      isDisposed: () => runtime.disposed,
      notifySourceCommit: (source) => runtime.notifySourceCommit?.(source),
      onNativeRootAborted: runtime.onNativeRootAborted,
      onNativeRootPrepared: runtime.onNativeRootPrepared,
      cancelledCorrelations: runtime.cancelledNativeRootCorrelations,
      pendingCommitQueue: runtime.pendingCommitQueue,
      pendingNativePublications: runtime.pendingNativePublications,
      recordError: (error) => this.recordError(error),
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
    if (isAcceptedPublicationRoot(commit, this.#publicationJoin, this.#acceptedPublicationContext))
      return;
    const current = runtime.preparedRootCommit ?? runtime.committedRootCommit;
    if (current !== null && current.epoch === commit.epoch && !samePublicationRoot(current, commit))
      return;
    const join = this.#publicationJoin;
    if (join !== null && samePublicationRoot(commit, join.prepared)) this.#publicationJoin = null;
    runtime.nativeInputCallbacks.cancelDeferredRoutesForRootEpoch(String(commit.epoch));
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
      discardOverlayFollowups: (rootEpoch) =>
        runtime.nativeReconciler?.discardNativeOverlayFollowups(rootEpoch),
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
    this.#acceptedPublicationContext = accepted;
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
    this.recordError(error);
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
      flushPublications: () => {
        flushNativeFacadePublications(
          runtime.nativeRouteBridge,
          runtime.interaction,
          runtime.pendingNativePublications,
          runtime.committedRootEpoch,
          (evidence) => this.#capabilities.setLastNativeCommit(evidence),
          () => this.#capabilities.nativeCommitAuthority(),
        );
      },
      assertHealthy: () =>
        assertNativeFacadeHealthy(runtime.failure, runtime.orchestrator?.lastError),
      recordError: (error) => this.recordError(error),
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
      recordError: (error) => this.recordError(error),
    });
  }

  private recordError(error: unknown): void {
    this.#runtime.recordError(error);
  }

  private recordRecoverableOutputError(error: unknown): void {
    this.#runtime.recordRecoverableOutputError(error);
  }

  private rejectPendingNativeInput(error: unknown): void {
    this.#runtime.rejectPendingNativeInput(error);
  }
}

function nativeMouseModeRestoreConfirmed(session: NativeSessionHandle | null): boolean {
  if (session === null) return false;
  try {
    return session.mouseModeRestoreStatus?.call(session) === "ConfirmedRestored";
  } catch {
    return false;
  }
}
