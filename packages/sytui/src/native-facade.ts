import {
  createNativeOrchestrator,
  createNativeSession,
  createNativeInteractionRouteBridge,
  type InputInteractionHost,
  type InputInteractionArtifactSnapshot,
  type NativeCommitEvidence,
  type NativeCommitContext,
  type NativeAppliedCommit,
  type NativeInputAdmission,
  type NativeOrchestratorSource,
  type NativeOrchestratorSourceCommit,
  type NodeTerminalNativeInputIngress,
  type NodeTerminalNativeInputResult,
  type NativeSessionHandle,
  type NativeResizeAcknowledgement,
  type NativeInteractionRouteBridge,
  type SemanticEventBatch,
} from "@sytui/host-node";
import { DEFAULT_THEME, type StyleEnvironment, type StyleTheme } from "@sytui/core";
import { createComponentReconciler } from "@sytui/jsx";
import type { SytuiApp } from "./facade-types.ts";
import type { AppSource, UIElement, UIViewport } from "./public-types.ts";
import { MAX_NATIVE_INPUT_ADMISSIONS, nativeEvidence } from "./native-input-boundary.ts";
import { attachNativeFacade } from "./native-facade-lifecycle.ts";
import {
  feedNativeInput,
  routeNativeInput,
  type PendingNativeInput,
} from "./native-facade-input.ts";
import {
  assertNativeOutputReceipt,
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
import { adaptNativeOutput } from "./native-facade-output.ts";
import { projectNativeRoot } from "./native-facade-theme.ts";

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
  readonly onOutput?: NativeOutputHandler;
  readonly onError?: (error: unknown) => void | Promise<void>;
}

type NativeFacadeSource = NativeOrchestratorSource;
type NativeComponentReconciler = ReturnType<typeof createComponentReconciler>;
type NativeOrchestrator = ReturnType<typeof createNativeOrchestrator>;

interface SourceWithIdle<State> extends AppSource<State> {
  readonly whenIdle?: () => Promise<void>;
}

interface PendingNativeCommit {
  readonly context: NativeCommitContext;
  readonly artifacts: InputInteractionArtifactSnapshot;
}

export interface NativeRootCommit {
  readonly epoch: bigint;
  readonly root: UIElement;
  readonly viewport: UIViewport | null;
}

export interface NativeRootCommitSource {
  readonly subscribe: (listener: (commit: NativeRootCommit) => void) => () => void;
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
  readonly #onOutput: NativeOutputHandler | undefined;
  readonly #onError: ((error: unknown) => void | Promise<void>) | undefined;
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
  readonly #pendingCommitQueue: PendingNativeCommit[] = [];
  readonly #pendingCommits = new Map<string, PendingNativeCommit>();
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
    this.#onOutput = options.onOutput;
    this.#onError = options.onError;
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
          notifySourceCommit("public");
          if (this.#rootCommitSource === undefined) this.#requestBackgroundDrain();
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
      this.#assertHealthy();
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
    this.#assertHealthy();
    if (!this.#started || this.#orchestrator === null || this.#session === null) return;
    await this.#rootCommitTail;
    await this.#orchestrator.flush();
    await this.#rootCommitTail;
    await this.#queueOutputDrain();
    this.#assertHealthy();
  }

  async whenIdle(): Promise<void> {
    this.#assertHealthy();
    await this.#rootCommitTail;
    const orchestrator = this.#orchestrator;
    if (orchestrator !== null) {
      await orchestrator.whenIdle();
      await this.#rootCommitTail;
      await this.#queueOutputDrain();
    }
    this.#assertHealthy();
  }

  resize(columns: number, rows: number): void {
    if (this.#disposed) return;
    this.#assertHealthy();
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
      const reconciler = createComponentReconciler({
        theme: this.#theme,
        styleEnvironment: this.#styleEnvironment,
      });
      this.#reconciler = reconciler;
      const routeBridge = this.#createRouteBridge();
      this.#nativeRouteBridge = routeBridge;
      const orchestrator = createNativeOrchestrator({
        session,
        source: this.#sourceBoundary,
        ...(routeBridge === null ? {} : { onInput: this.#routeNativeInput }),
        ...(routeBridge === null
          ? {}
          : {
              onResizeAcknowledged: (
                acknowledgement: NativeResizeAcknowledgement,
                origin: "control" | "physical",
              ): void => {
                if (origin === "control") {
                  routeBridge.suppressResizeSequence(acknowledgement.sequence);
                }
              },
            }),
        onCommitAdmitted: (acknowledgement): void => {
          this.#registerAdmittedCommit(acknowledgement.transaction);
        },
        onCommitAcknowledged: async (acknowledgement, _reason, applied): Promise<void> => {
          await this.#queueOutputDrain();
          this.#publishAcknowledgedCommit(acknowledgement, applied);
        },
        priority: "commit",
        beforeSessionDispose: () => this.#queueOutputDrain(),
        reconciler: {
          reconcile: () => {
            if (
              this.#rootCommitSource !== undefined &&
              this.#rootEpoch === this.#nativeRootEpoch &&
              this.#committedViewportEpoch === this.#nativeViewportEpoch
            ) {
              return null;
            }
            const viewport =
              this.#rootCommitSource === undefined ? this.#viewport : this.#committedViewport;
            const root =
              this.#rootProvider?.() ??
              this.#source.render(this.#source.getSnapshot(), {
                viewport: Object.freeze({ ...viewport }),
              });
            const result = reconciler.reconcile(
              projectNativeRoot(root, this.#theme, this.#styleEnvironment),
              new Map(),
            );
            const artifacts = this.#interaction?.artifacts;
            const targetBindings =
              artifacts === undefined || artifacts === null
                ? undefined
                : nativeTargetBindings(result.handles, artifacts);
            const context: NativeCommitContext | undefined =
              artifacts === undefined || artifacts === null
                ? undefined
                : Object.freeze({
                    sessionGeneration: artifacts.sessionGeneration,
                    sceneRevision: artifacts.sceneRevision,
                    rootEpoch: String(this.#rootEpoch),
                    columns: viewport.columns,
                    rows: viewport.rows,
                    ...(targetBindings === undefined ? {} : { targetBindings }),
                  });
            if (artifacts !== undefined && artifacts !== null && context !== undefined) {
              this.#pendingCommitQueue.push(Object.freeze({ context, artifacts }));
            }
            this.#nativeRootEpoch = this.#rootEpoch;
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
          feedInput: this.#feedNativeInput,
          resize: this.#resizeNativeInput,
        });
      }
      if (this.#disposed) throw new Error("native facade bridge was disposed during startup");
      await orchestrator.flush();
      if (this.#disposed) throw new Error("native facade bridge was disposed during startup");
      await this.#queueOutputDrain();
      if (this.#disposed) throw new Error("native facade bridge was disposed during startup");
      this.#assertHealthy();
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
    this.#backgroundPending = false;
    this.#pendingRootCommit = null;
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
      if (nativeRouteBridge !== null) this.#detachDisposeResources(nativeRouteBridge);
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

  #detachDisposeResources(nativeRouteBridge: NativeInteractionRouteBridge): void {
    if (this.#detachedDisposeOperation !== null) return;
    const orchestrator = this.#orchestrator;
    const reconciler = this.#reconciler;
    const session = this.#session;
    this.#detachedDisposeOperation = detachNativeFacadeResources({
      routeBridge: nativeRouteBridge,
      ...(orchestrator === null ? {} : { disposeOrchestrator: () => orchestrator.disposeAsync() }),
      disposeSource: () => this.#sourceBoundary.dispose(),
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
        this.#lastNativeCommit = null;
        this.#unsubscribe = null;
        this.#started = false;
      },
    });
    void this.#detachedDisposeOperation.catch((error: unknown) => this.#recordError(error));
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

  #publishAcknowledgedCommit(
    acknowledgement: {
      readonly accepted: boolean;
      readonly transaction: string;
    },
    applied?: NativeAppliedCommit,
  ): void {
    if (!acknowledgement.accepted) throw new Error("native session rejected an admitted commit");
    const pending = this.#pendingCommits.get(acknowledgement.transaction);
    this.#pendingCommits.delete(acknowledgement.transaction);
    const routeBridge = this.#nativeRouteBridge;
    if (pending === undefined || routeBridge === null) return;
    const currentArtifacts = this.#interaction?.artifacts;
    if (
      currentArtifacts !== undefined &&
      currentArtifacts !== null &&
      currentArtifacts.sceneRevision !== pending.artifacts.sceneRevision
    ) {
      try {
        if (BigInt(currentArtifacts.sceneRevision) > BigInt(pending.context.sceneRevision)) return;
      } catch {
        throw new Error("native applied commit has a non-numeric scene revision");
      }
    }
    if (applied !== undefined && applied.transaction !== acknowledgement.transaction) {
      throw new Error("native applied commit witness does not match its acknowledgement");
    }
    const witness = applied ?? {
      transaction: acknowledgement.transaction,
      ...pending.context,
    };
    if (
      witness.sessionGeneration !== pending.context.sessionGeneration ||
      witness.sceneRevision !== pending.context.sceneRevision ||
      witness.rootEpoch !== pending.context.rootEpoch ||
      witness.columns !== pending.context.columns ||
      witness.rows !== pending.context.rows
    ) {
      throw new Error("native applied commit witness does not match its admitted scene");
    }
    const commit: NativeCommitEvidence = Object.freeze({
      acknowledged: true,
      transaction: acknowledgement.transaction,
      sessionGeneration: witness.sessionGeneration,
      sceneRevision: witness.sceneRevision,
      rootEpoch: witness.rootEpoch,
      viewport: Object.freeze({ columns: witness.columns, rows: witness.rows }),
      ...(witness.geometry === undefined ? {} : { geometry: witness.geometry }),
    });
    this.#lastNativeCommit = commit;
    const published = routeBridge.publish(
      nativeEvidence(commit, pending.artifacts, witness.geometry, pending.context.targetBindings),
    );
    if (!published.ok) throw new Error(published.error.remedy);
  }

  readonly #routeNativeInput = async (
    batch: SemanticEventBatch,
    admissions?: readonly NativeInputAdmission[],
  ): Promise<void> => {
    await routeNativeInput(
      {
        routeBridge: this.#nativeRouteBridge,
        pending: this.#pendingNativeInput,
        inputAdmissions: this.#inputAdmissions,
        consumeInterrupts: this.#consumeInterrupts,
        suppressNativeResize: this.#suppressNativeResize,
        setPending: (pending) => {
          this.#pendingNativeInput = pending;
        },
      },
      batch,
      admissions,
    );
  };

  readonly #feedNativeInput = (
    bytes: Uint8Array,
  ): void | Promise<NodeTerminalNativeInputResult> => {
    if (this.#disposed && !this.#disposing) throw new Error("native facade bridge is disposed");
    const session = this.#session;
    if (session === null) throw new Error("native input arrived before the native session started");
    return feedNativeInput(
      {
        session,
        routeBridge: this.#nativeRouteBridge,
        pending: this.#pendingNativeInput,
        lastNativeCommit: this.#lastNativeCommit,
        inputAdmissions: this.#inputAdmissions,
        maxAdmissions: MAX_NATIVE_INPUT_ADMISSIONS,
        setPending: (pending) => {
          this.#pendingNativeInput = pending;
        },
        rejectPending: (error) => {
          this.#rejectPendingNativeInput(error);
        },
      },
      bytes,
    );
  };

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
    if (commit.epoch <= this.#rootEpoch) return;
    this.#rootEpoch = commit.epoch;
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
      this.#assertHealthy();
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

  #queueOutputDrain(): Promise<void> {
    const operation = this.#outputTail.then(() => this.#drainOutput());
    this.#outputTail = operation.then(
      () => undefined,
      (error: unknown) => {
        this.#outputFailure ??= error;
        this.#recordError(error);
      },
    );
    return operation;
  }

  async #drainOutput(): Promise<void> {
    const session = this.#session;
    if (session === null) return;
    while (session.pendingOutput() > 0) {
      const pending = session.pendingOutput();
      const bytes = session.drainOutput(pending);
      if (bytes.byteLength === 0) throw new Error("native facade output drain made no progress");
      const onOutput = this.#onOutput;
      if (onOutput === undefined) continue;
      const output = adaptNativeOutput(bytes, this.#styleEnvironment);
      const receipt = await onOutput(output);
      const expectedFrameId = `native-${this.#nativeOutputSequence + 1}`;
      assertNativeOutputReceipt(receipt, output, expectedFrameId);
      this.#nativeOutputSequence += 1;
    }
  }

  #assertHealthy(): void {
    const failure = this.#failure ?? this.#orchestrator?.lastError ?? null;
    if (failure === null) return;
    throw nativeError(failure);
  }

  #recordError(error: unknown): void {
    this.#rejectPendingNativeInput(error);
    if (this.#failure === null) {
      this.#failure = error;
      this.#rejectFailure?.(nativeError(error));
      this.#rejectFailure = null;
    }
    this.#lastError = error;
    if (this.#onError === undefined) return;
    try {
      const result = this.#onError(error);
      if (result !== undefined) void this.#observeReporter(result);
    } catch (cause: unknown) {
      this.#failure ??= cause;
      this.#lastError = cause;
    }
  }

  #rejectPendingNativeInput(error: unknown): void {
    const pending = this.#pendingNativeInput;
    if (pending === null) return;
    this.#pendingNativeInput = null;
    pending.reject(error);
  }

  async #observeReporter(result: Promise<void>): Promise<void> {
    try {
      await result;
    } catch (cause: unknown) {
      this.#failure ??= cause;
      this.#lastError = cause;
    }
  }
}

export function createNativeFacadeBridge<State>(
  options: NativeFacadeBridgeOptions<State>,
): NativeFacadeBridge<State> {
  return new NativeFacadeBridge(options);
}
export { attachNativeFacade };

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
