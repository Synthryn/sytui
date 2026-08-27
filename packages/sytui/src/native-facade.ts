import {
  createNativeSession,
  createNativeInteractionRouteBridge,
  type InputInteractionHost,
  type NativeCommitEvidence,
  type NativeCommitSubmission,
  type NativeAppliedCommit,
  type NativeInputAdmission,
  type NativeOutputWatermark,
  type NativeOrchestrator,
  type NativeOrchestratorReconcileReason,
  type NativeOrchestratorSource,
  type NativeOrchestratorSourceCommit,
  type NodeTerminalNativeInputIngress,
  type NodeTerminalNativeInputResult,
  type NativeSessionHandle,
  type NativeInteractionRouteBridge,
} from "@sytui/host-node";
import { DEFAULT_THEME, type StyleEnvironment, type StyleTheme } from "@sytui/core";
import { createComponentReconciler } from "@sytui/jsx";
import type { SytuiApp } from "./facade-types.ts";
import type { AppSource, UIElement, UIViewport } from "./public-types.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";
import { nativeCommitContext } from "./native-facade-context.ts";
import { MAX_NATIVE_INPUT_ADMISSIONS } from "./native-input-boundary.ts";
import { attachNativeFacade } from "./native-facade-lifecycle.ts";
import type { PendingNativeInput } from "./native-facade-input.ts";
import {
  nativeError,
  nativeTargetBindings,
  type NativeOutputHandler,
} from "./native-output-boundary.ts";
import {
  awaitNativeFacadeRoute,
  detachNativeFacadeResources,
  disposeNativeFacadeSession,
  observeNativeFacadeCleanup,
} from "./native-facade-disposal.ts";
import { drainNativeFacadeOutput, nativeOutputWatermark } from "./native-facade-output.ts";
import {
  createNativeFacadeInputCallbacks,
  type NativeFacadeInputCallbacks,
} from "./native-facade-input-callbacks.ts";
import { projectNativeRoot } from "./native-facade-theme.ts";
import {
  flushPendingNativePublicationsForEpoch,
  publishAcknowledgedNativeCommit,
  type NativeFacadePendingCommit,
  type NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import { createNativeFacadeOrchestrator } from "./native-facade-orchestrator.ts";
import { assertNativeFacadeHealthy, recordNativeFacadeError } from "./native-facade-error.ts";
import { assertNativeOutputAuthority } from "./native-output-authority.ts";

type NativeInputIngressHost = {
  readonly attachNativeInputIngress: (ingress: NodeTerminalNativeInputIngress) => () => void;
  readonly stopNativeInputAdmissions?: () => Promise<void>;
};

interface NativeFacadeBridgeOptions<State> {
  readonly source: AppSource<State>;
  readonly viewport: UIViewport;
  readonly rootProvider?: () => UIElement | null;
  readonly rootCommitSource?: NativeRootCommitSource;
  readonly interaction?: InputInteractionHost;
  readonly routeGeneration?: string;
  /** Consume terminal interrupt keys at the physical read boundary. */
  readonly consumeInterrupts?: boolean;
  readonly sessionFactory?: () => NativeSessionHandle;
  readonly inputIngressHost?: NativeInputIngressHost;
  readonly suppressNativeResize?: (operation: () => Promise<void>) => Promise<void>;
  /** Theme and terminal preferences used by the native retained projection. */
  readonly theme?: StyleTheme;
  readonly styleEnvironment?: StyleEnvironment;
  /** Require the framed output and applied-witness API used by the sole writer. */
  readonly nativeOutputAuthority?: boolean;
  readonly onOutput?: NativeOutputHandler;
  /** Stages the public frame/root witness before native admission. */
  readonly onNativeRootPrepared?: (correlation: {
    readonly frame: string;
    readonly rootEpoch: string;
  }) => void;
  /** Cancels a prepared witness when publication aborts before host admission. */
  readonly onNativeRootAborted?: (correlation: {
    readonly frame: string;
    readonly rootEpoch: string;
  }) => void;
  /** Called after the initial native output reconciliation has drained. */
  readonly onNativeOutputReady?: () => void;
  /** Binds an applied native witness before its bytes reach the host writer. */
  readonly onNativeOutputCorrelation?: (watermark: NativeOutputWatermark) => void;
  /** Called for an applied native commit that emitted no output bytes. */
  readonly onNativeOutputComplete?: (watermark: NativeOutputWatermark) => void;
  readonly onError?: (error: unknown) => void | Promise<void>;
}

type NativeFacadeSource = NativeOrchestratorSource;
type NativeComponentReconciler = ReturnType<typeof createComponentReconciler>;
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
  #reconciler: NativeComponentReconciler | null = null;
  #orchestrator: NativeOrchestrator | null = null;
  #unsubscribe: (() => void) | null = null;
  #startOperation: Promise<void> | null = null;
  #disposeOperation: Promise<void> | null = null;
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
  #nativeOutputSequence = 0;
  #nativeRouteBridge: NativeInteractionRouteBridge | null = null;
  #detachedDisposeOperation: Promise<void> | null = null;
  #pendingNativeInput: PendingNativeInput | null = null;
  readonly #inputAdmissions: NativeInputAdmission[] = [];
  #lastNativeCommit: NativeCommitEvidence | null = null;
  readonly #pendingCommitQueue: NativeFacadePendingCommit[] = [];
  readonly #pendingCommits = new Map<string, NativeFacadePendingCommit>();
  readonly #pendingNativePublications: NativeFacadePendingPublication[] = [];
  readonly #abortedRootEpochs = new Set<string>();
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
    this.#disposed = true;
    const operation = this.#disposeResources();
    this.#disposeOperation = operation;
    return operation;
  }

  async #start(): Promise<void> {
    try {
      const session = this.#sessionFactory();
      this.#session = session;
      if (this.#nativeOutputAuthority) assertNativeOutputAuthority(session, this.#onOutput);
      const reconciler = createComponentReconciler({
        theme: this.#theme,
        styleEnvironment: this.#styleEnvironment,
      });
      this.#reconciler = reconciler;
      const routeBridge = this.#createRouteBridge();
      this.#nativeRouteBridge = routeBridge;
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
        onCommitAdmitted: (acknowledgement): void => {
          this.#registerAdmittedCommit(acknowledgement.transaction);
        },
        shouldAdmitCommit: (submission) => this.#shouldAdmitNativeCommit(submission),
        onCommitAcknowledged: (acknowledgement, reason, applied) =>
          this.#handleCommitAcknowledged(acknowledgement, reason, applied),
        beforeSessionDispose: () => this.#queueOutputDrain(),
        reconciler: {
          reconcile: () => {
            if (
              this.#rootCommitSource !== undefined &&
              (this.#preparedRootCommit?.epoch ?? this.#rootEpoch) === this.#nativeRootEpoch &&
              this.#committedViewportEpoch === this.#nativeViewportEpoch
            ) {
              return null;
            }
            const preparedRoot = this.#preparedRootCommit ?? this.#committedRootCommit;
            const viewport =
              preparedRoot?.viewport ??
              (this.#rootCommitSource === undefined ? this.#viewport : this.#committedViewport);
            const root =
              preparedRoot?.root ??
              this.#rootProvider?.() ??
              this.#source.render(this.#source.getSnapshot(), {
                viewport: Object.freeze({ ...viewport }),
              });
            const result = reconciler.reconcile(
              projectNativeRoot(root, this.#theme, this.#styleEnvironment, viewport),
              new Map(),
            );
            const artifacts = preparedRoot?.artifacts ?? this.#interaction?.artifacts;
            const targetBindings =
              artifacts === undefined || artifacts === null
                ? undefined
                : nativeTargetBindings(result.handles, artifacts);
            const context = nativeCommitContext(
              artifacts,
              preparedRoot,
              this.#rootEpoch,
              viewport,
              targetBindings,
            );
            if (artifacts !== undefined && artifacts !== null && context !== undefined) {
              this.#pendingCommitQueue.push(Object.freeze({ context, artifacts }));
            }
            this.#nativeRootEpoch = preparedRoot?.epoch ?? this.#rootEpoch;
            this.#nativeViewportEpoch = this.#committedViewportEpoch;
            return context === undefined
              ? result.encoded
              : Object.freeze({ bytes: result.encoded, context });
          },
          dispose: () => {
            reconciler.dispose();
          },
        },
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
      try {
        await this.dispose();
      } catch (cleanupError: unknown) {
        throw new AggregateError([error, cleanupError], "native facade startup failed", {
          cause: cleanupError,
        });
      }
      throw nativeError(error);
    }
  }

  async #disposeResources(): Promise<void> {
    const failures: unknown[] = [];
    this.#disposing = true;
    this.#rejectPendingNativeInput(new Error("native facade bridge is disposing"));
    // Stop semantic ingress before joining the native scheduler.
    const nativeRouteBridge = this.#nativeRouteBridge;
    nativeRouteBridge?.close();
    await this.#observeCleanup(async () => {
      await this.#inputIngressHost?.stopNativeInputAdmissions?.();
    }, failures);
    const preparedRoot = this.#preparedRootCommit;
    if (preparedRoot !== null) {
      this.#rememberAbortedRootEpoch(preparedRoot.epoch);
      await this.#observeCleanup(async () => {
        this.#cancelNativeRootCorrelation(preparedRoot);
      }, failures);
    }
    this.#backgroundPending = false;
    this.#pendingRootCommit = null;
    this.#preparedRootCommit = null;
    this.#committedRootCommit = null;
    this.#removeRootCommit?.();
    this.#removeRootCommit = null;
    this.#removeInputIngress?.();
    this.#removeInputIngress = null;
    await this.#observeCleanup(() => this.#rootCommitTail, failures);
    await this.#observeCleanup(() => this.#backgroundTail, failures);
    await this.#observeCleanup(() => this.#outputTail, failures);
    let routeUnsettled = false;
    if (nativeRouteBridge !== null) {
      routeUnsettled = !(await awaitNativeFacadeRoute(nativeRouteBridge, (error: unknown) => {
        failures.push(error);
        this.#recordError(error);
      }));
    }
    if (routeUnsettled) {
      if (nativeRouteBridge !== null)
        await this.#observeCleanup(() => this.#detachDisposeResources(nativeRouteBridge), failures);
      this.#started = false;
      if (failures.length === 1) throw nativeError(failures[0]);
      if (failures.length > 1) {
        throw new AggregateError(failures, "native facade disposal failed");
      }
      return;
    }
    const orchestrator = this.#orchestrator;
    this.#orchestrator = null;
    await this.#observeCleanup(async () => {
      if (orchestrator !== null) await orchestrator.disposeAsync();
      else this.#sourceBoundary.dispose();
    }, failures);
    await this.#observeCleanup(() => this.#outputTail, failures);
    if (this.#outputFailure !== null && !failures.includes(this.#outputFailure)) {
      failures.push(this.#outputFailure);
    }
    this.#nativeRouteBridge = null;
    this.#inputAdmissions.length = 0;
    this.#pendingCommitQueue.length = 0;
    this.#pendingCommits.clear();
    this.#pendingNativePublications.length = 0;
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
    this.#started = false;
    if (failures.length === 1) throw nativeError(failures[0]);
    if (failures.length > 1) {
      throw new AggregateError(failures, "native facade disposal failed");
    }
  }

  async #observeCleanup(operation: () => Promise<void>, failures: unknown[]): Promise<void> {
    await observeNativeFacadeCleanup(operation, failures, (error) => this.#recordError(error));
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
        const preparedRoot = this.#preparedRootCommit;
        if (preparedRoot !== null) {
          this.#rememberAbortedRootEpoch(preparedRoot.epoch);
          this.#cancelNativeRootCorrelation(preparedRoot);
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

  #createRouteBridge(): NativeInteractionRouteBridge | null {
    const interaction = this.#interaction;
    if (interaction === undefined) return null;
    const artifacts = interaction.artifacts;
    if (artifacts === null) {
      throw new Error("native facade interaction host has no committed artifacts");
    }
    return createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: artifacts.sessionGeneration,
      ...(this.#routeGeneration === undefined ? {} : { routeGeneration: this.#routeGeneration }),
    });
  }

  #registerAdmittedCommit(transaction: string): void {
    const pending = this.#pendingCommitQueue.shift();
    if (pending === undefined) return;
    this.#pendingCommits.set(transaction, pending);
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
    this.#assertAppliedCorrelation(acknowledgement.transaction, applied);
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
    this.#publishAcknowledgedCommit(acknowledgement, applied);
  }

  #assertAppliedCorrelation(transaction: string, applied: NativeAppliedCommit): void {
    const pending = this.#pendingCommits.get(transaction);
    if (pending === undefined) return;
    if (pending.context.rootEpoch !== applied.rootEpoch) {
      throw new Error("native applied commit witness does not match its root epoch");
    }
    if (pending.context.frame !== undefined && pending.context.frame !== applied.frame) {
      throw new Error("native applied commit witness does not match its public frame");
    }
  }

  #publishAcknowledgedCommit(
    acknowledgement: {
      readonly accepted: boolean;
      readonly transaction: string;
    },
    applied: NativeAppliedCommit,
  ): void {
    publishAcknowledgedNativeCommit({
      acknowledgement,
      applied,
      currentArtifacts: this.#interaction?.artifacts,
      interaction: this.#interaction,
      onPublished: (commit) => {
        this.#lastNativeCommit = commit;
      },
      pendingPublications: this.#pendingNativePublications,
      routeBridge: this.#nativeRouteBridge,
      takePending: (transaction) => {
        const pending = this.#pendingCommits.get(transaction);
        this.#pendingCommits.delete(transaction);
        return pending;
      },
    });
  }

  readonly #resizeNativeInput = async (
    columns: number,
    rows: number,
  ): Promise<NodeTerminalNativeInputResult | void> => {
    await Promise.resolve();
    if (this.#disposed && !this.#disposing) throw new Error("native facade bridge is disposed");
    const session = this.#session;
    if (session === null)
      throw new Error("native resize arrived before the native session started");
    if (this.#viewport.columns === columns && this.#viewport.rows === rows) return;
    session.resize(columns, rows);
    this.#viewport.columns = columns;
    this.#viewport.rows = rows;
    this.#viewportEpoch += 1n;
    if (this.#rootCommitSource !== undefined) {
      this.#committedViewport.columns = columns;
      this.#committedViewport.rows = rows;
      this.#committedViewportEpoch = this.#viewportEpoch;
    }
    this.#notifySourceCommit?.("physical-resize");
    const interaction = this.#interaction;
    if (interaction === undefined) return;
    const event = Object.freeze({
      type: "resize" as const,
      columns,
      rows,
      routeGeneration: this.#routeGeneration ?? "0",
    });
    const result = interaction.dispatch(event);
    if (!result.ok) throw new Error(result.error.remedy);
    return Object.freeze({
      events: Object.freeze([event]),
      receipts: Object.freeze([result.value]),
    });
  };

  #queueRootCommit(commit: NativeRootCommit): void {
    if (this.#disposed) return;

    if (commit.phase === "aborted") {
      this.#rememberAbortedRootEpoch(commit.epoch);
      this.#cancelNativeRootCorrelation(commit);
      this.#discardPendingNativeCommit(commit.epoch);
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
      this.#stageNativeRootCorrelation(commit);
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
      this.#applyRootCommit(pending);
      return undefined;
    });
    this.#rootCommitTail = operation.then(
      () => undefined,
      (error: unknown) => {
        this.#recordError(error);
      },
    );
  }

  #applyRootCommit(commit: NativeRootCommit): void {
    if (commit.phase === "prepared") {
      if (commit.epoch > this.#rootEpoch) {
        this.#rootEpoch = commit.epoch;
        this.#preparedRootCommit = commit;
      }
      return;
    }
    if (commit.epoch <= this.#appliedRootEpoch) return;
    this.#appliedRootEpoch = commit.epoch;
    if (commit.epoch > this.#rootEpoch) this.#rootEpoch = commit.epoch;
    if (this.#preparedRootCommit?.epoch === commit.epoch) this.#preparedRootCommit = null;
    const viewport = commit.viewport ?? this.#viewport;
    const viewportChanged =
      this.#committedViewport.columns !== viewport.columns ||
      this.#committedViewport.rows !== viewport.rows;
    this.#committedViewport.columns = viewport.columns;
    this.#committedViewport.rows = viewport.rows;
    if (viewport.columns === this.#viewport.columns && viewport.rows === this.#viewport.rows) {
      this.#committedViewportEpoch = this.#viewportEpoch;
    }
    if (this.#orchestrator !== null) {
      if (viewportChanged) this.#orchestrator.resize(viewport.columns, viewport.rows);
      this.#notifySourceCommit?.("committed-root");
      this.#requestBackgroundDrain();
    }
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
      styleEnvironment: this.#styleEnvironment,
      requireFramedOutput: this.#nativeOutputAuthority,
      ...(watermark === undefined ? {} : { watermark }),
    });
  }

  #recordError(error: unknown): void {
    recordNativeFacadeError(error, {
      getFailure: () => this.#failure,
      onError: this.#onError,
      rejectPendingInput: (cause) => this.#rejectPendingNativeInput(cause),
      setFailure: (cause) => {
        this.#failure = cause;
      },
      setLastError: (cause) => {
        this.#lastError = cause;
      },
      takeFailureRejection: () => {
        const reject = this.#rejectFailure;
        this.#rejectFailure = null;
        return reject;
      },
    });
  }

  #rejectPendingNativeInput(error: unknown): void {
    const pending = this.#pendingNativeInput;
    if (pending === null) return;
    this.#pendingNativeInput = null;
    pending.reject(error);
  }

  #shouldAdmitNativeCommit(submission: NativeCommitSubmission | Uint8Array): boolean {
    if (submission instanceof Uint8Array || submission.context === undefined) return true;
    const rootEpoch = submission.context.rootEpoch;
    if (!this.#abortedRootEpochs.has(rootEpoch)) return true;
    this.#discardPendingNativeCommit(rootEpoch);
    return false;
  }

  #discardPendingNativeCommit(rootEpoch: string | bigint): void {
    const value = String(rootEpoch);
    for (let index = this.#pendingCommitQueue.length - 1; index >= 0; index -= 1) {
      if (this.#pendingCommitQueue[index]?.context.rootEpoch === value) {
        this.#pendingCommitQueue.splice(index, 1);
      }
    }
  }

  #rememberAbortedRootEpoch(epoch: bigint): void {
    const rootEpoch = String(epoch);
    this.#abortedRootEpochs.delete(rootEpoch);
    this.#abortedRootEpochs.add(rootEpoch);
    while (this.#abortedRootEpochs.size > 256) {
      const oldest = this.#abortedRootEpochs.values().next().value;
      if (oldest === undefined) return;
      this.#abortedRootEpochs.delete(oldest);
    }
  }

  #stageNativeRootCorrelation(commit: NativeRootCommit): void {
    const frame = commit.frameId;
    if (frame === undefined || frame.length === 0) return;
    this.#onNativeRootPrepared?.({ frame, rootEpoch: String(commit.epoch) });
  }

  #cancelNativeRootCorrelation(commit: NativeRootCommit): void {
    const frame = commit.frameId;
    if (frame === undefined || frame.length === 0) return;
    this.#onNativeRootAborted?.({ frame, rootEpoch: String(commit.epoch) });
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
