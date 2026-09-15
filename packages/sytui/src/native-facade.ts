import {
  createNativeSession,
  type InputInteractionHost,
  type NativeCommitEvidence,
  type NativeInputAdmission,
  type NativeOutputWatermark,
  type NativeOrchestrator,
  type NativeOrchestratorSource,
  type NativeOrchestratorSourceCommit,
  type NativeSessionOwnership,
  type NodeTerminalNativeInputResult,
  type NativeSessionHandle,
  type NativeTextSelection,
  type NativeFrameSnapshot,
  type NativeInteractionRouteBridge,
} from "@sytui/host-node";
import { DEFAULT_THEME, type StyleEnvironment, type StyleTheme } from "@sytui/core";
import type { createComponentReconciler } from "@sytui/jsx";
import type { AppSource, UIElement } from "./public-types.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";
import type { NativeFacadeBridgeOptions, NativeInputIngressHost } from "./native-facade-options.ts";
import { MAX_NATIVE_INPUT_ADMISSIONS } from "./native-input-boundary.ts";
import { attachNativeFacade } from "./native-facade-lifecycle.ts";
import type { PendingNativeInput } from "./native-facade-input.ts";
import { nativeError, type NativeOutputHandler } from "./native-output-boundary.ts";
import {
  nativeFacadeCommitAuthority,
  type NativeFacadeCommitAuthority,
} from "./native-facade-authority.ts";
import {
  disposeNativeFacadeResources,
  disposeNativeFacadeFinalResources,
  disposeNativeFacadeSession,
  nativeFacadeDisposalStatus,
  setNativeFacadeDisposalStatus,
} from "./native-facade-disposal.ts";
import { detachNativeFacadeBridgeResources } from "./native-facade-detached.ts";
import { NativeFacadeOutputQueue } from "./native-facade-output-queue.ts";
import {
  createNativeFacadeInputCallbacks,
  type NativeFacadeInputCallbacks,
} from "./native-facade-input-callbacks.ts";
import { nativeOutputContext } from "./native-facade-context.ts";
import {
  drainNativeFacadeAfterIdle,
  requestNativeFacadeBackgroundDrain,
} from "./native-facade-idle.ts";
import type { createNativeFacadeReconciler } from "./native-facade-reconciler.ts";
import {
  flushNativeFacadePublications,
  type NativeFacadePendingCommit,
  type NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import { createNativeFacadeResizeHandler } from "./native-facade-resize.ts";
import {
  assertNativeFacadeHealthy,
  ignoreNativeCommitAdmissionObserverError,
  recordNativeFacadeError,
  reportRecoverableNativeFacadeError,
  takeNativeFacadeFailureRejection,
} from "./native-facade-error.ts";
import { abortNativeFacadeRootCommit } from "./native-facade-root-abort.ts";
import { queueNativeFacadeRootCommit } from "./native-facade-root-queue.ts";
import {
  cancelNativeRootCorrelation,
  clearNativeTracking,
  rememberAbortedRootEpoch,
} from "./native-facade-root-support.ts";
import { startNativeFacade } from "./native-facade-start.ts";
import {
  acquireNativeSessionLease,
  hasNativeSessionLease,
  markNativeSessionHostClosed,
  registerNativeSessionLease,
  releaseNativeSessionLease,
} from "./native-session-lease.ts";

interface SourceWithIdle<State> extends AppSource<State> {
  readonly whenIdle?: () => Promise<void>;
}

/**
 * Maintains a bounded native projection of a public source without exposing
 * the host package or mutation protocol in the public facade types. The
 * terminal host remains the physical stream and lifecycle authority while
 * the native session owns admitted input parsing and frame output. Public
 * source invalidations, committed roots, and viewport changes mirror into the
 * native projection. Semantic input routes through the interaction host while
 * native output reaches the host's sole physical writer.
 */
export class NativeFacadeBridge<State> {
  readonly #source: SourceWithIdle<State>;
  readonly #viewport: { columns: number; rows: number };
  readonly #committedViewport: { columns: number; rows: number };
  readonly #rootProvider: (() => UIElement | null) | undefined;
  readonly #rootCommitSource: NativeRootCommitSource | undefined;
  readonly #interaction: InputInteractionHost | undefined;
  readonly #routeGeneration: string | undefined;
  readonly #consumeInterrupts: boolean;
  readonly #sessionFactory: () => NativeSessionHandle;
  readonly #sessionOwnership: NativeSessionOwnership;
  readonly #nativeOutputOwnership: "host" | "native";
  readonly #outputContext: ReturnType<typeof nativeOutputContext>;
  readonly #inputIngressHost: NativeInputIngressHost | undefined;
  readonly #selection: (() => NativeTextSelection | undefined) | undefined;
  readonly #selectionFrame: ((frame: NativeFrameSnapshot | null) => void) | undefined;
  readonly #suppressNativeResize: ((operation: () => Promise<void>) => Promise<void>) | undefined;
  readonly #theme: StyleTheme;
  readonly #styleEnvironment: StyleEnvironment;
  readonly #nativeOutputAuthority: boolean;
  readonly #onOutput: NativeOutputHandler | undefined;
  readonly #onNativeRootPrepared:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
  readonly #onNativeRootAborted:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
  readonly #onNativeOutputReady: (() => void) | undefined;
  readonly #onNativeOutputCorrelation: ((watermark: NativeOutputWatermark) => void) | undefined;
  readonly #onNativeOutputComplete: ((watermark: NativeOutputWatermark) => void) | undefined;
  readonly #onError: ((error: unknown) => void | Promise<void>) | undefined;
  readonly #nativeInputCallbacks: NativeFacadeInputCallbacks;
  readonly #sourceBoundary: NativeOrchestratorSource;
  #session: NativeSessionHandle | null = null;
  #reconciler: ReturnType<typeof createComponentReconciler> | null = null;
  #nativeReconciler: ReturnType<typeof createNativeFacadeReconciler> | null = null;
  #orchestrator: NativeOrchestrator | null = null;
  #unsubscribe: (() => void) | null = null;
  #startOperation: Promise<void> | null = null;
  #disposeOperation: Promise<void> | null = null;
  #disposeResourcesOperation: Promise<void> | null = null;
  #disposeRequested = false;
  #backgroundTail: Promise<void> = Promise.resolve();
  #rootCommitTail: Promise<void> = Promise.resolve();
  #backgroundPending = false;
  #backgroundRunning = false;
  #pendingRootCommit: NativeRootCommit | null = null;
  #preparedRootCommit: NativeRootCommit | null = null;
  #committedRootCommit: NativeRootCommit | null = null;
  #rootCommitScheduled = false;
  #removeRootCommit: (() => void) | null = null;
  #removeInputIngress: (() => void) | null = null;
  #notifySourceCommit: ((source: string) => void) | null = null;
  #disposed = false;
  #disposing = false;
  #started = false;
  #terminalDisposalPending = false;
  #revision = 0n;
  #viewportEpoch = 0n;
  #committedViewportEpoch = 0n;
  #nativeViewportEpoch = -1n;
  #rootEpoch = 0n;
  #committedRootEpoch = 0n;
  #appliedRootEpoch = 0n;
  #nativeRootEpoch = -1n;
  #lastError: unknown = null;
  #failure: unknown = null;
  readonly #output: NativeFacadeOutputQueue;
  #recoverableOutputFailure: unknown = null;
  #nativeRouteBridge: NativeInteractionRouteBridge | null = null;
  #detachedDisposeOperation: Promise<void> | null = null;
  #pendingNativeInput: PendingNativeInput | null = null;
  readonly #inputAdmissions: NativeInputAdmission[] = [];
  #lastNativeCommit: NativeCommitEvidence | null = null;
  readonly #pendingCommitQueue: NativeFacadePendingCommit[] = [];
  readonly #pendingCommits = new Map<string, NativeFacadePendingCommit>();
  readonly #nativeRecovery = new Set<string>();
  readonly #abortedRecovery = new Set<string>();
  readonly #pendingNativePublications: NativeFacadePendingPublication[] = [];
  readonly #abortedRootEpochs = new Set<string>();
  readonly #cancelledNativeRootCorrelations = new Set<string>();
  #publishedSelectionFrame: NativeFrameSnapshot | null | undefined;
  readonly #resizeNativeInput: (
    columns: number,
    rows: number,
  ) => Promise<NodeTerminalNativeInputResult | void>;
  readonly #failureSignal: Promise<never>;
  #rejectFailure: ((error: unknown) => void) | null = null;

  constructor(options: NativeFacadeBridgeOptions<State>) {
    this.#source = options.source;
    this.#viewport = { columns: options.viewport.columns, rows: options.viewport.rows };
    this.#committedViewport = { columns: options.viewport.columns, rows: options.viewport.rows };
    this.#rootProvider = options.rootProvider;
    this.#rootCommitSource = options.rootCommitSource;
    this.#interaction = options.interaction;
    this.#routeGeneration = options.routeGeneration;
    this.#consumeInterrupts = options.consumeInterrupts === true;
    this.#sessionFactory = options.sessionFactory ?? createNativeSession;
    this.#sessionOwnership = options.sessionOwnership ?? "app";
    this.#nativeOutputOwnership = options.nativeOutputOwnership ?? "host";
    this.#outputContext = nativeOutputContext(options);
    this.#inputIngressHost = options.inputIngressHost;
    this.#selection = options.selection;
    this.#selectionFrame = options.selectionFrame;
    this.#suppressNativeResize = options.suppressNativeResize;
    this.#theme = options.theme ?? DEFAULT_THEME;
    this.#styleEnvironment = options.styleEnvironment ?? {};
    this.#nativeOutputAuthority = options.nativeOutputAuthority === true;
    this.#onOutput = options.onOutput;
    this.#onNativeRootPrepared = options.onNativeRootPrepared;
    this.#onNativeRootAborted = options.onNativeRootAborted;
    this.#onNativeOutputReady = options.onNativeOutputReady;
    this.#onNativeOutputCorrelation = options.onNativeOutputCorrelation;
    this.#onNativeOutputComplete = options.onNativeOutputComplete;
    this.#onError = options.onError;
    this.#output = new NativeFacadeOutputQueue({
      nativeOutputAuthority: this.#nativeOutputAuthority,
      onComplete: this.#onNativeOutputComplete,
      onOutput: this.#onOutput,
      recordError: (error) => this.#recordError(error),
      session: () => this.#session,
    });
    this.#nativeInputCallbacks = createNativeFacadeInputCallbacks({
      consumeInterrupts: this.#consumeInterrupts,
      inputAdmissions: this.#inputAdmissions,
      lastNativeCommit: () => this.#lastNativeCommit,
      maxAdmissions: MAX_NATIVE_INPUT_ADMISSIONS,
      pending: () => this.#pendingNativeInput,
      rejectPending: (error) => this.#rejectPendingNativeInput(error),
      routeBridge: () => this.#nativeRouteBridge,
      session: () => this.#session,
      setPending: (pending) => {
        this.#pendingNativeInput = pending;
      },
      suppressNativeResize: this.#suppressNativeResize,
      disposed: () => this.#disposed,
      disposing: () => this.#disposing,
    });
    this.#resizeNativeInput = createNativeFacadeResizeHandler({
      committedViewport: this.#committedViewport,
      disposed: () => this.#disposed,
      disposing: () => this.#disposing,
      interaction: this.#interaction,
      notifySourceCommit: (source) => this.#notifySourceCommit?.(source),
      rootCommitSource: this.#rootCommitSource,
      routeGeneration: this.#routeGeneration,
      session: () => this.#session,
      setCommittedViewportEpoch: (epoch) => {
        this.#committedViewportEpoch = epoch;
      },
      setViewportEpoch: (epoch) => {
        this.#viewportEpoch = epoch;
      },
      viewport: this.#viewport,
      viewportEpoch: () => this.#viewportEpoch,
    });
    this.#failureSignal = new Promise<never>((_resolve, reject) => {
      this.#rejectFailure = reject;
    });
    void this.#failureSignal.catch(() => undefined);
    let notify: ((commit: NativeOrchestratorSourceCommit) => void) | null = null;
    const notifySourceCommit = (source: string): void => {
      this.#revision += 1n;
      notify?.({
        revision: this.#revision,
        changes: Object.freeze([{ kind: "source", source }]),
      });
    };
    this.#notifySourceCommit = notifySourceCommit;
    this.#sourceBoundary = {
      subscribe: (listener) => {
        notify = listener;
        const upstreamUnsubscribe = this.#source.subscribe(() => {
          if (this.#disposed) return;
          if (this.#rootCommitSource === undefined) {
            notifySourceCommit("public");
            this.#requestBackgroundDrain();
          }
        });
        let active = true;
        const unsubscribe = (): void => {
          if (!active) return;
          upstreamUnsubscribe();
          active = false;
          if (this.#unsubscribe === unsubscribe) this.#unsubscribe = null;
          notify = null;
        };
        this.#unsubscribe = unsubscribe;
        return unsubscribe;
      },
      whenIdle: () => this.#source.whenIdle?.() ?? Promise.resolve(),
      dispose: () => {
        const unsubscribe = this.#unsubscribe;
        if (unsubscribe === null) {
          notify = null;
          return;
        }
        unsubscribe();
      },
    };
    this.#removeRootCommit =
      this.#rootCommitSource?.subscribe((commit) => this.#queueRootCommit(commit)) ?? null;
  }

  get started(): boolean {
    return this.#started;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get lastError(): unknown {
    return this.#lastError;
  }

  get session(): NativeSessionHandle | null {
    return this.#session;
  }

  prepare(): void {
    if (this.#nativeOutputOwnership !== "native" || this.#session !== null) return;
    const session = this.#sessionFactory();
    this.#setSessionLease(acquireNativeSessionLease(session), session);
  }

  #setSessionLease(release: () => void, session: NativeSessionHandle): void {
    this.#session = session;
    registerNativeSessionLease(
      this,
      release,
      this.#nativeOutputOwnership === "native",
      this.#sessionOwnership === "app" ? session : null,
    );
  }

  hostClosed(): void {
    markNativeSessionHostClosed(this);
  }

  waitForFailure(): Promise<never> {
    return this.#failureSignal;
  }

  async start(): Promise<void> {
    if (this.#disposed) throw new Error("native facade bridge is disposed");
    if (this.#started) {
      assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
      return;
    }
    if (this.#startOperation !== null) return this.#startOperation;
    const operation = this.#start();
    this.#startOperation = operation;
    try {
      await operation;
    } finally {
      if (this.#startOperation === operation) this.#startOperation = null;
    }
  }

  async flush(): Promise<void> {
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
    if (!this.#started || this.#orchestrator === null || this.#session === null) return;
    await this.#rootCommitTail;
    await this.#orchestrator.flush();
    await this.#rootCommitTail;
    await this.#output.queueAndSettle();
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
  }

  async whenIdle(): Promise<void> {
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
    await this.#rootCommitTail;
    const orchestrator = this.#orchestrator;
    if (orchestrator !== null) {
      await orchestrator.whenIdle();
      await this.#rootCommitTail;
      await this.#output.queueAndSettle();
    }
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
  }

  resize(columns: number, rows: number): void {
    if (this.#disposed) return;
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
    if (this.#viewport.columns === columns && this.#viewport.rows === rows) return;
    try {
      Object.assign(this.#viewport, { columns, rows });
      this.#viewportEpoch += 1n;
      if (this.#rootCommitSource === undefined) this.#orchestrator?.resize(columns, rows);
      else if (!this.#started) Object.assign(this.#committedViewport, { columns, rows });
    } catch (error: unknown) {
      this.#recordError(error);
      throw nativeError(error);
    }
  }

  async dispose(): Promise<void> {
    if (this.#disposeOperation !== null) return this.#disposeOperation;
    if (
      this.#disposeResourcesOperation !== null &&
      nativeFacadeDisposalStatus(this) === "complete"
    ) {
      this.#disposeOperation = this.#disposeResourcesOperation;
      return this.#disposeOperation;
    }
    setNativeFacadeDisposalStatus(this, "pending");
    this.#started = false;
    this.#disposeRequested = true;
    const startOperation = this.#startOperation;
    const operation =
      startOperation === null
        ? this.#disposeNow()
        : startOperation.then(
            () => this.#disposeNow(),
            () => this.#disposeNow(),
          );
    this.#disposeOperation = operation;
    void operation.then(
      () => undefined,
      () => {
        if (this.#disposeOperation !== operation) return;
        if (nativeFacadeDisposalStatus(this) === "uncertain") return;
        this.#disposeOperation = null;
        this.#disposeResourcesOperation = null;
      },
    );
    return operation;
  }

  #disposeNow(): Promise<void> {
    if (this.#disposeResourcesOperation !== null) return this.#disposeResourcesOperation;
    this.#disposed = true;
    const operation = this.#disposeResources().catch((error: unknown) =>
      ignoreNativeCommitAdmissionObserverError(error, this.#failure),
    );
    this.#disposeResourcesOperation = operation;
    void operation.then(
      () => {
        const status = nativeFacadeDisposalStatus(this);
        if (status === "idle" || status === "pending") {
          setNativeFacadeDisposalStatus(this, "complete");
        }
        return undefined;
      },
      () => {
        if (this.#disposeResourcesOperation === operation) this.#disposeResourcesOperation = null;
        if (nativeFacadeDisposalStatus(this) === "pending") {
          setNativeFacadeDisposalStatus(this, "failed");
        }
      },
    );
    return operation;
  }

  async #start(): Promise<void> {
    return startNativeFacade({
      source: this.#source,
      sourceBoundary: this.#sourceBoundary,
      viewport: this.#viewport,
      committedViewport: this.#committedViewport,
      committedViewportEpoch: () => this.#committedViewportEpoch,
      committedRootCommit: () => this.#committedRootCommit,
      preparedRootCommit: () => this.#preparedRootCommit,
      rootCommitSource: this.#rootCommitSource,
      rootEpoch: () => this.#rootEpoch,
      rootProvider: this.#rootProvider,
      routeGeneration: this.#routeGeneration,
      nativeRootEpoch: () => this.#nativeRootEpoch,
      nativeViewportEpoch: () => this.#nativeViewportEpoch,
      setNativeRootEpoch: (epoch) => (this.#nativeRootEpoch = epoch),
      setNativeViewportEpoch: (epoch) => (this.#nativeViewportEpoch = epoch),
      interaction: this.#interaction,
      selection: this.#selection,
      theme: this.#theme,
      styleEnvironment: this.#styleEnvironment,
      sessionFactory: () => this.#session ?? this.#sessionFactory(),
      sessionOwnership: this.#sessionOwnership,
      nativeOutputOwnership: this.#nativeOutputOwnership,
      nativeOutputAuthority: this.#nativeOutputAuthority,
      onOutput: this.#onOutput,
      onNativeOutputReady: this.#onNativeOutputReady,
      output: this.#output,
      outputContext: this.#outputContext,
      nativeInputCallbacks: this.#nativeInputCallbacks,
      inputIngressHost: this.#inputIngressHost,
      pendingCommitQueue: this.#pendingCommitQueue,
      pendingCommits: this.#pendingCommits,
      nativeRecovery: this.#nativeRecovery,
      abortedRecovery: this.#abortedRecovery,
      abortedRootEpochs: this.#abortedRootEpochs,
      pendingNativePublications: this.#pendingNativePublications,
      onNativeRootAborted: this.#onNativeRootAborted,
      onNativeOutputCorrelation: this.#onNativeOutputCorrelation,
      cancelledCorrelations: this.#cancelledNativeRootCorrelations,
      getNativeCommitAuthority: () => this.#nativeCommitAuthority(),
      resizeNativeInput: this.#resizeNativeInput,
      isStarting: () => this.#startOperation !== null,
      isDisposed: () => this.#disposed,
      getFailure: () => this.#failure,
      getNativeReconciler: () => this.#nativeReconciler,
      getNativeRouteBridge: () => this.#nativeRouteBridge,
      recoverableOutputFailure: () => this.#recoverableOutputFailure,
      clearRecoverableOutputFailure: () => {
        if (this.#lastError === this.#recoverableOutputFailure) this.#lastError = null;
        this.#recoverableOutputFailure = null;
      },
      setLastNativeCommit: (commit) => this.#setLastNativeCommit(commit),
      setSessionLease: this.#setSessionLease.bind(this),
      hasSessionLease: () => hasNativeSessionLease(this),
      setReconciler: (reconciler) => (this.#reconciler = reconciler),
      setNativeRouteBridge: (bridge) => (this.#nativeRouteBridge = bridge),
      setNativeReconciler: (reconciler) => (this.#nativeReconciler = reconciler),
      setOrchestrator: (orchestrator) => (this.#orchestrator = orchestrator),
      setRemoveInputIngress: (remove) => (this.#removeInputIngress = remove),
      requestReconcile: (source) => this.#notifySourceCommit?.(source),
      recordError: (error) => this.#recordError(error),
      recordRecoverableOutputError: (error) => this.#recordRecoverableOutputError(error),
      disposeNow: () => this.#disposeNow(),
      disposeRequested: () => this.#disposeRequested,
      takeTerminalDisposalPending: () => {
        const pending = this.#terminalDisposalPending;
        this.#terminalDisposalPending = false;
        return pending;
      },
      markTerminalDisposalPending: () => (this.#terminalDisposalPending = true),
      setStarted: (started) => (this.#started = started),
    });
  }

  #nativeCommitAuthority(): NativeFacadeCommitAuthority {
    return nativeFacadeCommitAuthority({
      artifacts: this.#interaction?.artifacts,
      committedRootCommit: this.#committedRootCommit,
      committedViewport: this.#committedViewport,
      preparedRootCommit: this.#preparedRootCommit,
      rootCommitSource: this.#rootCommitSource,
      viewport: this.#viewport,
    });
  }

  #setLastNativeCommit(commit: NativeCommitEvidence | null): void {
    this.#lastNativeCommit = commit;
    const frame = commit?.nativeFrame ?? null;
    if (frame === this.#publishedSelectionFrame) return;
    this.#publishedSelectionFrame = frame;
    this.#selectionFrame?.(frame);
  }

  #disposeResources(): Promise<void> {
    this.#disposing = true;
    const nativeRouteBridge = this.#nativeRouteBridge;
    const preparedRoot = this.#preparedRootCommit;
    const orchestrator = this.#orchestrator;
    return disposeNativeFacadeResources({
      abortPreparedRoot:
        preparedRoot === null
          ? undefined
          : () => {
              rememberAbortedRootEpoch(this.#abortedRootEpochs, preparedRoot.epoch);
              return Promise.resolve().then(() =>
                cancelNativeRootCorrelation(
                  this.#onNativeRootAborted,
                  preparedRoot,
                  this.#cancelledNativeRootCorrelations,
                ),
              );
            },
      clearPendingState: () => {
        this.#backgroundPending = false;
        this.#pendingRootCommit = this.#preparedRootCommit = this.#committedRootCommit = null;
        this.#pendingCommitQueue.length = this.#pendingNativePublications.length = 0;
        clearNativeTracking(this.#pendingCommits, this.#nativeRecovery, this.#abortedRecovery);
        this.#removeRootCommit?.();
        this.#removeRootCommit = null;
        this.#removeInputIngress?.();
        this.#removeInputIngress = null;
      },
      detachDisposeResources: () =>
        nativeRouteBridge === null
          ? Promise.resolve()
          : this.#detachDisposeResources(nativeRouteBridge),
      disposeFinalResources: (failures) =>
        disposeNativeFacadeFinalResources(
          {
            clearFinalState: () => {
              this.#nativeRouteBridge = null;
              this.#inputAdmissions.length = this.#pendingCommitQueue.length = 0;
              clearNativeTracking(
                this.#pendingCommits,
                this.#nativeRecovery,
                this.#abortedRecovery,
              );
              this.#pendingNativePublications.length = 0;
              this.#output.clear();
              this.#setLastNativeCommit(null);
              if (this.#sessionOwnership === "caller") this.#session = null;
            },
            reconciler: this.#nativeReconciler ?? this.#reconciler,
            orchestrator,
            currentOrchestrator: () => this.#orchestrator,
            disposeReconciler: (reconciler) => reconciler.dispose(),
            clearReconcilerIfCurrent: (reconciler) => {
              if (this.#nativeReconciler === reconciler) this.#nativeReconciler = null;
              if (this.#reconciler === reconciler || this.#nativeReconciler === null)
                this.#reconciler = null;
            },
            session: this.#sessionOwnership === "app" ? this.#session : null,
            disposeSession: disposeNativeFacadeSession,
            releaseSessionLease: () => releaseNativeSessionLease(this),
            clearSessionIfCurrent: (session) => {
              if (this.#session === session) this.#session = null;
            },
            recordError: (error) => this.#recordError(error),
          },
          failures,
        ),
      disposeOrchestrator: async () => {
        if (orchestrator !== null) {
          await orchestrator.disposeAsync();
          if (this.#orchestrator === orchestrator) this.#orchestrator = null;
        } else {
          this.#sourceBoundary.dispose();
        }
      },
      inputIngressHost: this.#inputIngressHost,
      onError: (error: unknown) => this.#recordError(error),
      outputFailure: () => {
        return this.#output.failure;
      },
      outputTail: () => this.#output.tail,
      rejectPendingNativeInput: () =>
        this.#rejectPendingNativeInput(new Error("native facade bridge is disposing")),
      routeBridge: nativeRouteBridge,
      onDisposalComplete: () => setNativeFacadeDisposalStatus(this, "complete"),
      onDisposalFailed: () => setNativeFacadeDisposalStatus(this, "failed"),
      onRouteUnsettled: () => setNativeFacadeDisposalStatus(this, "uncertain"),
      setStarted: (started) => {
        this.#started = started;
      },
      tails: [() => this.#rootCommitTail, () => this.#backgroundTail, () => this.#output.tail],
    });
  }

  #detachDisposeResources(nativeRouteBridge: NativeInteractionRouteBridge): Promise<void> {
    if (this.#detachedDisposeOperation !== null) return this.#detachedDisposeOperation;
    const orchestrator = this.#orchestrator;
    const nativeReconciler = this.#nativeReconciler;
    const reconciler = this.#reconciler;
    const session = this.#session;
    const operation = detachNativeFacadeBridgeResources({
      routeBridge: nativeRouteBridge,
      orchestrator,
      reconciler: nativeReconciler ?? reconciler,
      session: this.#sessionOwnership === "app" ? session : null,
      disposeSource: () => this.#sourceBoundary.dispose(),
      onError: (error: unknown) => {
        this.#recordError(error);
      },
      onFailure: (routeSettled) =>
        setNativeFacadeDisposalStatus(this, routeSettled ? "failed" : "uncertain"),
      onRouteSettled: (error: unknown) => {
        if (error !== null) this.#recordError(error);
      },
      onStatus: (status) => {
        setNativeFacadeDisposalStatus(this, status);
        if (status === "complete") {
          releaseNativeSessionLease(this);
          this.#disposeOperation = Promise.resolve();
          this.#disposeResourcesOperation = Promise.resolve();
          if (this.#orchestrator === orchestrator) this.#orchestrator = null;
          if (this.#nativeReconciler === nativeReconciler) this.#nativeReconciler = null;
          if (this.#reconciler === reconciler) this.#reconciler = null;
          if (this.#session === session) this.#session = null;
        } else {
          this.#disposeOperation = null;
          this.#disposeResourcesOperation = null;
        }
      },
      clearOrchestratorIfCurrent: (current) => {
        if (this.#orchestrator === current) this.#orchestrator = null;
      },
      clearReconcilerIfCurrent: (current) => {
        if (this.#nativeReconciler === current) this.#nativeReconciler = null;
        if (this.#reconciler === current) this.#reconciler = null;
      },
      clearSessionIfCurrent: (current) => {
        if (this.#session === current) this.#session = null;
        releaseNativeSessionLease(this);
      },
      release: () => {
        if (this.#nativeRouteBridge === nativeRouteBridge) this.#nativeRouteBridge = null;
        if (this.#nativeReconciler === nativeReconciler) this.#nativeReconciler = null;
        if (this.#reconciler === reconciler) this.#reconciler = null;
        if (this.#session === session) this.#session = null;
        this.#inputAdmissions.length = this.#pendingCommitQueue.length = 0;
        clearNativeTracking(this.#pendingCommits, this.#nativeRecovery, this.#abortedRecovery);
        const preparedRoot = this.#preparedRootCommit;
        if (preparedRoot !== null) {
          rememberAbortedRootEpoch(this.#abortedRootEpochs, preparedRoot.epoch);
          cancelNativeRootCorrelation(
            this.#onNativeRootAborted,
            preparedRoot,
            this.#cancelledNativeRootCorrelations,
          );
        }
        this.#preparedRootCommit = this.#committedRootCommit = null;
        this.#pendingNativePublications.length = 0;
        this.#output.clear();
        this.#setLastNativeCommit(null);
        this.#started = false;
      },
    });
    this.#detachedDisposeOperation = operation;
    return operation;
  }

  #queueRootCommit(commit: NativeRootCommit): void {
    queueNativeFacadeRootCommit(commit, {
      abort: (nextCommit) => this.#abortRootCommit(nextCommit),
      abortedRootEpochs: this.#abortedRootEpochs,
      appliedRootEpoch: () => this.#appliedRootEpoch,
      committedRootEpoch: () => this.#committedRootEpoch,
      committedViewport: this.#committedViewport,
      committedViewportEpoch: () => this.#committedViewportEpoch,
      currentAuthority: () => this.#nativeCommitAuthority(),
      getLastNativeCommit: () => this.#lastNativeCommit,
      getNativeRouteBridge: () => this.#nativeRouteBridge,
      getOrchestrator: () => this.#orchestrator,
      getPendingRootCommit: () => this.#pendingRootCommit,
      getPreparedRootCommit: () => this.#preparedRootCommit,
      getRootCommitScheduled: () => this.#rootCommitScheduled,
      getRootEpoch: () => this.#rootEpoch,
      getViewportEpoch: () => this.#viewportEpoch,
      interaction: this.#interaction,
      isDisposed: () => this.#disposed,
      notifySourceCommit: (source) => this.#notifySourceCommit?.(source),
      onNativeRootAborted: this.#onNativeRootAborted,
      onNativeRootPrepared: this.#onNativeRootPrepared,
      cancelledCorrelations: this.#cancelledNativeRootCorrelations,
      pendingCommitQueue: this.#pendingCommitQueue,
      pendingNativePublications: this.#pendingNativePublications,
      recordError: (error) => this.#recordError(error),
      removeNativeOutputRootEpoch: (rootEpoch) => this.#output.removeRootEpoch(rootEpoch),
      requestBackgroundDrain: () => this.#requestBackgroundDrain(),
      setAppliedRootEpoch: (epoch) => void (this.#appliedRootEpoch = epoch),
      setCommittedRootEpoch: (epoch) => void (this.#committedRootEpoch = epoch),
      setCommittedRootCommit: (nextCommit) => void (this.#committedRootCommit = nextCommit),
      setCommittedViewportEpoch: (epoch) => void (this.#committedViewportEpoch = epoch),
      setLastNativeCommit: (nextCommit) => this.#setLastNativeCommit(nextCommit),
      setNativeRootEpoch: (epoch) => void (this.#nativeRootEpoch = epoch),
      setNativeViewportEpoch: (epoch) => void (this.#nativeViewportEpoch = epoch),
      setPendingRootCommit: (nextCommit) => void (this.#pendingRootCommit = nextCommit),
      setPreparedRootCommit: (nextCommit) => void (this.#preparedRootCommit = nextCommit),
      setRootCommitScheduled: (scheduled) => void (this.#rootCommitScheduled = scheduled),
      setRootCommitTail: (tail) => void (this.#rootCommitTail = tail),
      setRootEpoch: (epoch) => void (this.#rootEpoch = epoch),
      viewport: this.#viewport,
    });
  }

  #abortRootCommit(commit: NativeRootCommit): void {
    abortNativeFacadeRootCommit(commit, {
      abortedRootEpochs: this.#abortedRootEpochs,
      discardOverlayFollowups: (rootEpoch) =>
        this.#nativeReconciler?.discardNativeOverlayFollowups(rootEpoch),
      output: this.#output,
      onNativeRootAborted: this.#onNativeRootAborted,
      cancelledCorrelations: this.#cancelledNativeRootCorrelations,
      pendingCommitQueue: this.#pendingCommitQueue,
      pendingPublications: this.#pendingNativePublications,
      pendingCommits: this.#pendingCommits,
      nativeRecoveryTransactions: this.#nativeRecovery,
      abortedRecoveryTransactions: this.#abortedRecovery,
      getLastNativeCommit: () => this.#lastNativeCommit,
      setLastNativeCommit: (lastNativeCommit) => this.#setLastNativeCommit(lastNativeCommit),
      setNativeRootEpoch: (epoch) => (this.#nativeRootEpoch = epoch),
      setNativeViewportEpoch: (epoch) => (this.#nativeViewportEpoch = epoch),
      getPreparedRootCommit: () => this.#preparedRootCommit,
      setPreparedRootCommit: (preparedRootCommit) =>
        void (this.#preparedRootCommit = preparedRootCommit),
      getPendingRootCommit: () => this.#pendingRootCommit,
      setPendingRootCommit: (pendingRootCommit) => (this.#pendingRootCommit = pendingRootCommit),
      getRootEpoch: () => this.#rootEpoch,
      setRootEpoch: (epoch) => (this.#rootEpoch = epoch),
      getCommittedRootCommit: () => this.#committedRootCommit,
      hasOrchestrator: () => this.#orchestrator !== null,
      notifySourceCommit: (source) => this.#notifySourceCommit?.(source),
      requestBackgroundDrain: () => this.#requestBackgroundDrain(),
    });
  }

  async #drainAfterNativeIdle(): Promise<void> {
    await drainNativeFacadeAfterIdle({
      orchestrator: this.#orchestrator,
      disposed: () => this.#disposed,
      queueOutput: () => this.#output.queueAndSettle(),
      flushPublications: () => {
        flushNativeFacadePublications(
          this.#nativeRouteBridge,
          this.#interaction,
          this.#pendingNativePublications,
          this.#committedRootEpoch,
          (evidence) => this.#setLastNativeCommit(evidence),
          () => this.#nativeCommitAuthority(),
        );
      },
      assertHealthy: () => assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError),
      recordError: (error) => this.#recordError(error),
    });
  }

  #requestBackgroundDrain(): void {
    requestNativeFacadeBackgroundDrain({
      disposed: () => this.#disposed,
      pending: () => this.#backgroundPending,
      setPending: (pending) => (this.#backgroundPending = pending),
      running: () => this.#backgroundRunning,
      setRunning: (running) => (this.#backgroundRunning = running),
      drain: () => this.#drainAfterNativeIdle(),
      setTail: (tail) => void (this.#backgroundTail = tail),
      recordError: (error) => this.#recordError(error),
    });
  }

  #recordError(error: unknown): void {
    recordNativeFacadeError(error, {
      getFailure: () => this.#failure,
      onError: this.#onError,
      rejectPendingInput: (cause) => this.#rejectPendingNativeInput(cause),
      setFailure: (cause) => (this.#failure = cause),
      setLastError: (cause) => (this.#lastError = cause),
      takeFailureRejection: () =>
        takeNativeFacadeFailureRejection(
          () => this.#rejectFailure,
          () => (this.#rejectFailure = null),
        ),
    });
  }

  #recordRecoverableOutputError(error: unknown): void {
    this.#lastError = error;
    this.#recoverableOutputFailure = error;
    reportRecoverableNativeFacadeError(error, this.#onError, (cause) => this.#recordError(cause));
  }

  #rejectPendingNativeInput(error: unknown): void {
    const pending = this.#pendingNativeInput;
    if (pending === null) return;
    this.#pendingNativeInput = null;
    pending.reject(error);
  }
}

export function createNativeFacadeBridge<State>(
  options: NativeFacadeBridgeOptions<State>,
): NativeFacadeBridge<State> {
  return new NativeFacadeBridge(options);
}

export { attachNativeFacade };

export type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";

export type { NativeFacadeBridgeOptions };
export { trackNativeRoot } from "./native-root-tracker.ts";
