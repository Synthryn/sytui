import {
  createNativeSession,
  type InputInteractionHost,
  type NativeCommitEvidence,
  type NativeAppliedCommit,
  type NativeInputAdmission,
  type NativeOutputWatermark,
  type NativeOrchestrator,
  type NativeOrchestratorReconcileReason,
  type NativeOrchestratorSource,
  type NativeOrchestratorSourceCommit,
  type NodeTerminalNativeInputResult,
  type NativeSessionHandle,
  type NativeInteractionRouteBridge,
} from "@sytui/host-node";
import { DEFAULT_THEME, type StyleEnvironment, type StyleTheme } from "@sytui/core";
import { createComponentReconciler } from "@sytui/jsx";
import type { SytuiApp } from "./facade-types.ts";
import type { AppSource, UIElement, UIViewport } from "./public-types.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";
import type { NativeFacadeBridgeOptions, NativeInputIngressHost } from "./native-facade-options.ts";
import { MAX_NATIVE_INPUT_ADMISSIONS } from "./native-input-boundary.ts";
import { attachNativeFacade } from "./native-facade-lifecycle.ts";
import type { PendingNativeInput } from "./native-facade-input.ts";
import { nativeError, type NativeOutputHandler } from "./native-output-boundary.ts";
import {
  detachNativeFacadeResources,
  disposeNativeFacadeResources,
  disposeNativeFacadeSession,
} from "./native-facade-disposal.ts";
import { drainNativeFacadeOutput, nativeOutputWatermark } from "./native-facade-output.ts";
import {
  createNativeFacadeInputCallbacks,
  type NativeFacadeInputCallbacks,
} from "./native-facade-input-callbacks.ts";
import { nativeOutputContext, type NativeFacadeOutputContext } from "./native-facade-context.ts";
import { createNativeFacadeReconciler } from "./native-facade-reconciler.ts";
import {
  flushPendingNativePublicationsForEpoch,
  publishAcknowledgedNativeCommit,
  registerNativeFacadeCommit,
  type NativeFacadePendingCommit,
  type NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import { createNativeFacadeOrchestrator } from "./native-facade-orchestrator.ts";
import { createNativeFacadeResizeHandler } from "./native-facade-resize.ts";
import { createNativeFacadeRouteBridge } from "./native-facade-routing.ts";
import { handleNativeFacadeCommitFailure } from "./native-facade-recovery.ts";
import {
  assertNativeFacadeHealthy,
  recordNativeFacadeError,
  reportRecoverableNativeFacadeError,
  scheduleNativeFacadeDisposal,
  takeNativeFacadeFailureRejection,
} from "./native-facade-error.ts";
import { assertNativeOutputAuthority } from "./native-output-authority.ts";
import { applyNativeFacadeRootCommit } from "./native-facade-root-apply.ts";
import {
  assertAppliedNativeCorrelation,
  cancelNativeRootCorrelation,
  discardPendingNativeCommit,
  rememberAbortedRootEpoch,
  shouldAdmitNativeCommit,
  stageNativeRootCorrelation,
} from "./native-facade-root-support.ts";

type NativeFacadeSource = NativeOrchestratorSource;
interface SourceWithIdle<State> extends AppSource<State> {
  readonly whenIdle?: () => Promise<void>;
}

/**
 * Maintains a bounded native projection of a public source without exposing
 * the host package or mutation protocol in the public facade types. The
 * terminal host remains the physical stream and lifecycle authority while
 * the native session owns admitted input parsing and frame output. Public
 * source invalidations, committed roots, and explicit viewport changes are
 * mirrored into the native projection. Native semantic input is routed back
 * through the TypeScript interaction host, while applied native output is
 * delivered to the host's sole physical writer.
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
  readonly #outputContext: ReturnType<typeof nativeOutputContext>;
  readonly #inputIngressHost: NativeInputIngressHost | undefined;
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
  readonly #sourceBoundary: NativeFacadeSource;
  #session: NativeSessionHandle | null = null;
  #reconciler: ReturnType<typeof createComponentReconciler> | null = null;
  #orchestrator: NativeOrchestrator | null = null;
  #unsubscribe: (() => void) | null = null;
  #startOperation: Promise<void> | null = null;
  #disposeOperation: Promise<void> | null = null;
  #disposeResourcesOperation: Promise<void> | null = null;
  #disposeRequested = false;
  #outputTail: Promise<void> = Promise.resolve();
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
  #outputFailure: unknown = null;
  #recoverableOutputFailure: unknown = null;
  #nativeOutputSequence = 0;
  #nativeRouteBridge: NativeInteractionRouteBridge | null = null;
  #detachedDisposeOperation: Promise<void> | null = null;
  #pendingNativeInput: PendingNativeInput | null = null;
  readonly #inputAdmissions: NativeInputAdmission[] = [];
  #lastNativeCommit: NativeCommitEvidence | null = null;
  readonly #pendingCommitQueue: NativeFacadePendingCommit[] = [];
  readonly #pendingCommits = new Map<string, NativeFacadePendingCommit>();
  readonly #nativeRecoveryTransactions = new Set<string>();
  readonly #pendingNativePublications: NativeFacadePendingPublication[] = [];
  readonly #abortedRootEpochs = new Set<string>();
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
    this.#outputContext = nativeOutputContext(options);
    this.#inputIngressHost = options.inputIngressHost;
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
          active = false;
          try {
            upstreamUnsubscribe();
          } finally {
            if (this.#unsubscribe === unsubscribe) this.#unsubscribe = null;
            notify = null;
          }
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

  /** Rejects when an asynchronous native operation makes the bridge unusable. */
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
    await this.#queueOutputDrain();
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
  }

  async whenIdle(): Promise<void> {
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
    await this.#rootCommitTail;
    const orchestrator = this.#orchestrator;
    if (orchestrator !== null) {
      await orchestrator.whenIdle();
      await this.#rootCommitTail;
      await this.#queueOutputDrain();
    }
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
  }

  resize(columns: number, rows: number): void {
    if (this.#disposed) return;
    assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
    try {
      this.#viewport.columns = columns;
      this.#viewport.rows = rows;
      this.#viewportEpoch += 1n;
      if (this.#rootCommitSource === undefined) this.#orchestrator?.resize(columns, rows);
    } catch (error: unknown) {
      this.#recordError(error);
      throw nativeError(error);
    }
  }

  async dispose(): Promise<void> {
    if (this.#disposeOperation !== null) return this.#disposeOperation;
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
    return operation;
  }

  #disposeNow(): Promise<void> {
    if (this.#disposeResourcesOperation !== null) return this.#disposeResourcesOperation;
    this.#disposed = true;
    const operation = this.#disposeResources();
    this.#disposeResourcesOperation = operation;
    return operation;
  }

  async #start(): Promise<void> {
    try {
      const session = this.#sessionFactory();
      this.#session = session;
      if (this.#nativeOutputAuthority) assertNativeOutputAuthority(session, this.#onOutput);
      const componentReconciler = createComponentReconciler({
        theme: this.#theme,
        styleEnvironment: this.#styleEnvironment,
      });
      this.#reconciler = componentReconciler;
      const routeBridge = createNativeFacadeRouteBridge(this.#interaction, this.#routeGeneration);
      this.#nativeRouteBridge = routeBridge;
      const reconciler = createNativeFacadeReconciler({
        committedRootCommit: () => this.#committedRootCommit,
        committedViewport: this.#committedViewport,
        committedViewportEpoch: () => this.#committedViewportEpoch,
        componentReconciler,
        interaction: this.#interaction,
        nativeRootEpoch: () => this.#nativeRootEpoch,
        nativeViewportEpoch: () => this.#nativeViewportEpoch,
        pendingCommitQueue: this.#pendingCommitQueue,
        ...this.#outputContext,
        preparedRootCommit: () => this.#preparedRootCommit,
        rootCommitSource: this.#rootCommitSource,
        rootEpoch: () => this.#rootEpoch,
        rootProvider: this.#rootProvider,
        setNativeRootEpoch: (epoch) => {
          this.#nativeRootEpoch = epoch;
        },
        setNativeViewportEpoch: (epoch) => {
          this.#nativeViewportEpoch = epoch;
        },
        source: this.#source,
        styleEnvironment: this.#styleEnvironment,
        theme: this.#theme,
        viewport: this.#viewport,
      });
      const orchestrator = createNativeFacadeOrchestrator({
        session,
        source: this.#sourceBoundary,
        routeBridge,
        onInput: this.#nativeInputCallbacks.routeNativeInput,
        onInputRecords: this.#nativeInputCallbacks.routeNativeInputRecords,
        onResizeAcknowledged: (acknowledgement, origin): void => {
          if (routeBridge !== null && origin === "control") {
            routeBridge.suppressResizeSequence(acknowledgement.sequence);
          }
        },
        onCommitAdmitted: (acknowledgement, submission, recoveryFor): void => {
          registerNativeFacadeCommit(
            acknowledgement.transaction,
            this.#pendingCommitQueue,
            this.#pendingCommits,
            submission,
            recoveryFor,
            this.#abortedRootEpochs,
          );
          if (recoveryFor !== undefined) {
            this.#nativeRecoveryTransactions.delete(recoveryFor);
            this.#nativeRecoveryTransactions.add(acknowledgement.transaction);
          }
        },
        onCommitFailure: (transaction, recoveryRequired, error) =>
          handleNativeFacadeCommitFailure({
            transaction,
            recoveryRequired,
            error,
            pendingCommits: this.#pendingCommits,
            pendingCommitQueue: this.#pendingCommitQueue,
            pendingPublications: this.#pendingNativePublications,
            recoveryTransactions: this.#nativeRecoveryTransactions,
            onRecoverableError: (cause) => this.#recordRecoverableOutputError(cause),
          }),
        onTerminalFailure: (error) => {
          const startup = this.#startOperation !== null;
          if (startup) this.#terminalDisposalPending = true;
          this.#recordError(error);
          if (!startup)
            scheduleNativeFacadeDisposal(this.dispose.bind(this), this.#recordError.bind(this));
        },
        shouldAdmitCommit: (submission) =>
          shouldAdmitNativeCommit(submission, this.#abortedRootEpochs, this.#pendingCommitQueue),
        onCommitAcknowledged: (acknowledgement, reason, applied) =>
          this.#handleCommitAcknowledged(acknowledgement, reason, applied),
        beforeSessionDispose: () => this.#queueOutputDrain(),
        reconciler,
        columns: this.#viewport.columns,
        rows: this.#viewport.rows,
        onError: (error) => this.#recordError(error),
      });
      this.#orchestrator = orchestrator;
      const inputIngressHost = this.#inputIngressHost;
      if (inputIngressHost !== undefined) {
        this.#removeInputIngress = inputIngressHost.attachNativeInputIngress({
          feedInput: this.#nativeInputCallbacks.feedNativeInput,
          resize: this.#resizeNativeInput,
          eof: this.#nativeInputCallbacks.eofNativeInput,
          signal: this.#nativeInputCallbacks.signalNativeInput,
          composition: this.#nativeInputCallbacks.compositionNativeInput,
        });
      }
      if (this.#disposed) throw new Error("native facade bridge was disposed during startup");
      await orchestrator.flush();
      if (this.#disposed) throw new Error("native facade bridge was disposed during startup");
      await this.#queueOutputDrain();
      this.#onNativeOutputReady?.();
      if (this.#disposed) throw new Error("native facade bridge was disposed during startup");
      assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
      this.#started = true;
    } catch (error: unknown) {
      this.#recordError(error);
      const terminalDisposalPending = this.#terminalDisposalPending;
      this.#terminalDisposalPending = false;
      try {
        if (!this.#disposeRequested || terminalDisposalPending) await this.#disposeNow();
      } catch (cleanupError: unknown) {
        throw new AggregateError([error, cleanupError], "native facade startup failed", {
          cause: cleanupError,
        });
      }
      throw nativeError(error);
    }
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
                cancelNativeRootCorrelation(this.#onNativeRootAborted, preparedRoot),
              );
            },
      clearPendingState: () => {
        this.#backgroundPending = false;
        this.#pendingRootCommit = null;
        this.#preparedRootCommit = null;
        this.#committedRootCommit = null;
        this.#pendingCommitQueue.length = 0;
        this.#pendingCommits.clear();
        this.#nativeRecoveryTransactions.clear();
        this.#pendingNativePublications.length = 0;
        this.#removeRootCommit?.();
        this.#removeRootCommit = null;
        this.#removeInputIngress?.();
        this.#removeInputIngress = null;
      },
      detachDisposeResources: () =>
        nativeRouteBridge === null
          ? Promise.resolve()
          : this.#detachDisposeResources(nativeRouteBridge),
      disposeFinalResources: (failures) => {
        this.#nativeRouteBridge = null;
        this.#inputAdmissions.length = 0;
        this.#lastNativeCommit = null;
        const reconciler = this.#reconciler;
        this.#reconciler = null;
        if (orchestrator === null && reconciler !== null) {
          try {
            reconciler.dispose();
          } catch (error: unknown) {
            failures.push(error);
            this.#recordError(error);
          }
        }
        const session = this.#session;
        this.#session = null;
        disposeNativeFacadeSession(session, (error: unknown) => {
          failures.push(error);
          this.#recordError(error);
        });
        this.#unsubscribe = null;
      },
      disposeOrchestrator: async () => {
        this.#orchestrator = null;
        if (orchestrator !== null) await orchestrator.disposeAsync();
        else this.#sourceBoundary.dispose();
      },
      inputIngressHost: this.#inputIngressHost,
      onError: (error: unknown) => this.#recordError(error),
      outputFailure: () => this.#outputFailure,
      outputTail: () => this.#outputTail,
      rejectPendingNativeInput: () =>
        this.#rejectPendingNativeInput(new Error("native facade bridge is disposing")),
      routeBridge: nativeRouteBridge,
      setStarted: (started) => (this.#started = started),
      tails: [() => this.#rootCommitTail, () => this.#backgroundTail, () => this.#outputTail],
    });
  }

  #detachDisposeResources(nativeRouteBridge: NativeInteractionRouteBridge): Promise<void> {
    if (this.#detachedDisposeOperation !== null) return this.#detachedDisposeOperation;
    const orchestrator = this.#orchestrator;
    const reconciler = this.#reconciler;
    const session = this.#session;
    const sourceBoundary = this.#sourceBoundary;
    const operation = detachNativeFacadeResources({
      routeBridge: nativeRouteBridge,
      ...(orchestrator === null ? {} : { disposeOrchestrator: () => orchestrator.disposeAsync() }),
      disposeSource: () => sourceBoundary.dispose(),
      disposeReconciler: () => reconciler?.dispose(),
      disposeSession: () =>
        disposeNativeFacadeSession(session, (error) => this.#recordError(error)),
      onError: (error: unknown) => this.#recordError(error),
      release: () => {
        if (this.#nativeRouteBridge === nativeRouteBridge) this.#nativeRouteBridge = null;
        if (this.#orchestrator === orchestrator) this.#orchestrator = null;
        if (this.#reconciler === reconciler) this.#reconciler = null;
        if (this.#session === session) this.#session = null;
        this.#inputAdmissions.length = 0;
        this.#pendingCommitQueue.length = 0;
        this.#pendingCommits.clear();
        this.#nativeRecoveryTransactions.clear();
        const preparedRoot = this.#preparedRootCommit;
        if (preparedRoot !== null) {
          rememberAbortedRootEpoch(this.#abortedRootEpochs, preparedRoot.epoch);
          cancelNativeRootCorrelation(this.#onNativeRootAborted, preparedRoot);
        }
        this.#preparedRootCommit = null;
        this.#committedRootCommit = null;
        this.#pendingNativePublications.length = 0;
        this.#lastNativeCommit = null;
        this.#unsubscribe = null;
        this.#started = false;
      },
    });
    this.#detachedDisposeOperation = operation;
    return operation;
  }

  async #handleCommitAcknowledged(
    acknowledgement: { readonly accepted: boolean; readonly transaction: string },
    _reason: NativeOrchestratorReconcileReason,
    applied: NativeAppliedCommit,
  ): Promise<void> {
    const pending = this.#pendingCommits.get(acknowledgement.transaction);
    if (this.#abortedRootEpochs.has(pending?.context.rootEpoch ?? applied.rootEpoch)) {
      this.#pendingCommits.delete(acknowledgement.transaction);
      await this.#queueOutputDrain(nativeOutputWatermark(applied), true);
      return;
    }
    assertAppliedNativeCorrelation(this.#pendingCommits.get(acknowledgement.transaction), applied);
    const watermark = nativeOutputWatermark(applied);
    this.#onNativeOutputCorrelation?.(watermark);
    const outputSequence = this.#nativeOutputSequence;
    await this.#queueOutputDrain(watermark);
    if (this.#disposed || this.#failure !== null) return;
    if (this.#abortedRootEpochs.has(applied.rootEpoch)) return;
    if (this.#nativeOutputSequence === outputSequence) {
      this.#onNativeOutputComplete?.(watermark);
    }
    if (this.#disposed || this.#failure !== null) return;
    publishAcknowledgedNativeCommit({
      acknowledgement,
      applied,
      currentArtifacts: this.#interaction?.artifacts,
      interaction: this.#interaction,
      onPublished: (commit) => {
        this.#lastNativeCommit = commit;
      },
      pendingCommits: this.#pendingCommits,
      pendingPublications: this.#pendingNativePublications,
      routeBridge: this.#nativeRouteBridge,
    });
    this.#nativeRecoveryTransactions.delete(acknowledgement.transaction);
    if (this.#recoverableOutputFailure !== null) {
      if (this.#lastError === this.#recoverableOutputFailure) this.#lastError = null;
      this.#recoverableOutputFailure = null;
    }
  }

  #queueRootCommit(commit: NativeRootCommit): void {
    if (this.#disposed) return;

    if (commit.phase === "aborted") {
      rememberAbortedRootEpoch(this.#abortedRootEpochs, commit.epoch);
      cancelNativeRootCorrelation(this.#onNativeRootAborted, commit);
      discardPendingNativeCommit(this.#pendingCommitQueue, commit.epoch);
      this.#pendingNativePublications.splice(
        0,
        this.#pendingNativePublications.length,
        ...this.#pendingNativePublications.filter(
          (publication) => publication.rootEpoch !== String(commit.epoch),
        ),
      );
      if (this.#lastNativeCommit?.rootEpoch === String(commit.epoch)) {
        this.#lastNativeCommit = null;
      }
      this.#nativeRootEpoch = -1n;
      this.#nativeViewportEpoch = -1n;
      if (this.#preparedRootCommit?.epoch === commit.epoch) {
        this.#preparedRootCommit = null;
      }
      if (this.#pendingRootCommit?.epoch === commit.epoch) {
        this.#pendingRootCommit = null;
      }
      if (this.#orchestrator !== null) {
        this.#notifySourceCommit?.("aborted-root");
        this.#requestBackgroundDrain();
      }
      return;
    }

    // Prepared roots must become visible to the native reconciler before the
    // source listener's already-queued scheduler microtask can run. The
    // corresponding committed phase still updates the public viewport and
    // retries evidence publication after the renderer releases its lease.
    if (commit.phase === "prepared") {
      if (commit.epoch <= this.#rootEpoch) return;
      this.#rootEpoch = commit.epoch;
      this.#preparedRootCommit = commit;
      stageNativeRootCorrelation(this.#onNativeRootPrepared, commit);
      if (this.#orchestrator !== null) {
        this.#notifySourceCommit?.("prepared-root");
        this.#requestBackgroundDrain();
      }
      return;
    }

    if (this.#abortedRootEpochs.has(String(commit.epoch))) return;
    if (commit.epoch <= this.#committedRootEpoch) return;
    this.#committedRootEpoch = commit.epoch;
    if (commit.epoch > this.#rootEpoch) this.#rootEpoch = commit.epoch;
    this.#committedRootCommit = commit;
    if (this.#preparedRootCommit?.epoch === commit.epoch) this.#preparedRootCommit = null;
    flushPendingNativePublicationsForEpoch(
      this.#nativeRouteBridge,
      this.#interaction,
      this.#pendingNativePublications,
      (evidence) => {
        this.#lastNativeCommit = evidence;
      },
      String(commit.epoch),
    );
    this.#pendingRootCommit = commit;
    if (this.#rootCommitScheduled) return;
    this.#rootCommitScheduled = true;
    const operation = Promise.resolve().then(() => {
      this.#rootCommitScheduled = false;
      const pending = this.#pendingRootCommit;
      this.#pendingRootCommit = null;
      if (pending === null || this.#disposed) return undefined;
      applyNativeFacadeRootCommit(pending, {
        appliedRootEpoch: () => this.#appliedRootEpoch,
        committedViewport: this.#committedViewport,
        committedViewportEpoch: () => this.#committedViewportEpoch,
        notifySourceCommit: (source) => this.#notifySourceCommit?.(source),
        orchestrator: this.#orchestrator,
        preparedRootCommit: () => this.#preparedRootCommit,
        requestBackgroundDrain: () => this.#requestBackgroundDrain(),
        rootEpoch: () => this.#rootEpoch,
        setAppliedRootEpoch: (epoch) => {
          this.#appliedRootEpoch = epoch;
        },
        setCommittedViewportEpoch: (epoch) => {
          this.#committedViewportEpoch = epoch;
        },
        setPreparedRootCommit: (nextCommit) => {
          this.#preparedRootCommit = nextCommit;
        },
        setRootEpoch: (epoch) => {
          this.#rootEpoch = epoch;
        },
        viewport: this.#viewport,
        viewportEpoch: () => this.#viewportEpoch,
      });
      return undefined;
    });
    this.#rootCommitTail = operation.then(
      () => undefined,
      (error: unknown) => {
        this.#recordError(error);
      },
    );
  }

  async #drainAfterNativeIdle(): Promise<void> {
    const orchestrator = this.#orchestrator;
    if (orchestrator === null || this.#disposed) return;
    try {
      await orchestrator.whenIdle();
      if (this.#disposed) return;
      await this.#queueOutputDrain();
      assertNativeFacadeHealthy(this.#failure, this.#orchestrator?.lastError);
    } catch (error: unknown) {
      this.#recordError(error);
    }
  }

  #requestBackgroundDrain(): void {
    if (this.#disposed) return;
    this.#backgroundPending = true;
    if (this.#backgroundRunning) return;
    this.#backgroundRunning = true;
    const operation = this.#drainBackground();
    this.#backgroundTail = operation;
    void operation.catch((error: unknown) => this.#recordError(error));
  }

  async #drainBackground(): Promise<void> {
    try {
      while (this.#backgroundPending && !this.#disposed) {
        this.#backgroundPending = false;
        await this.#drainAfterNativeIdle();
      }
    } finally {
      this.#backgroundRunning = false;
    }
  }

  #queueOutputDrain(watermark?: NativeOutputWatermark, discard = false): Promise<void> {
    const operation = this.#outputTail.then(() => this.#drainOutput(watermark, discard));
    this.#outputTail = operation.then(
      () => undefined,
      (error: unknown) => {
        this.#outputFailure ??= error;
        this.#recordError(error);
      },
    );
    return operation;
  }

  async #drainOutput(watermark?: NativeOutputWatermark, discard = false): Promise<void> {
    await drainNativeFacadeOutput({
      onOutput: discard ? undefined : this.#onOutput,
      outputSequence: this.#nativeOutputSequence,
      session: this.#session,
      setOutputSequence: (sequence) => {
        this.#nativeOutputSequence = sequence;
      },
      requireFramedOutput: this.#nativeOutputAuthority,
      ...(watermark === undefined ? {} : { watermark }),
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

export function attachNativeBridge<State>(
  app: SytuiApp<State>,
  source: AppSource<State>,
  viewport: UIViewport,
  rootProvider: () => UIElement | null,
): SytuiApp<State> {
  return attachNativeFacade(app, createNativeFacadeBridge({ source, viewport, rootProvider }));
}
export type { NativeFacadeBridgeOptions };
export { trackNativeRoot } from "./native-root-tracker.ts";
