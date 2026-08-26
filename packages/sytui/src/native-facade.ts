import {
  createNativeOrchestrator,
  createNativeSession,
  createNativeInteractionRouteBridge,
  type InputInteractionArtifactSnapshot,
  type InputInteractionHost,
  type NativeInteractionEvidence,
  type NativeOrchestratorSource,
  type NativeOrchestratorSourceCommit,
  type NativeSessionHandle,
  type NativeInteractionRouteBridge,
  type SemanticEvent,
  type SemanticEventBatch,
  type SemanticEventTarget,
} from "@sytui/host-node";
import { createComponentReconciler } from "@sytui/jsx";
import type {
  SytuiApp,
  SytuiRenderContext,
  SytuiRenderOutput,
  SytuiRenderRoot,
} from "./facade-types.ts";
import type { AppSource, UIElement, UIViewport } from "./public-types.ts";

interface NativeFacadeBridgeOptions<State> {
  readonly source: AppSource<State>;
  readonly viewport: UIViewport;
  readonly rootProvider?: () => UIElement | null;
  readonly rootCommitSource?: NativeRootCommitSource;
  readonly interaction?: InputInteractionHost;
  readonly routeGeneration?: string;
  readonly sessionFactory?: () => NativeSessionHandle;
  readonly onOutput?: (bytes: Uint8Array) => void | Promise<void>;
  readonly onError?: (error: unknown) => void | Promise<void>;
}

type NativeFacadeSource = NativeOrchestratorSource;
type NativeComponentReconciler = ReturnType<typeof createComponentReconciler>;
type NativeOrchestrator = ReturnType<typeof createNativeOrchestrator>;

interface SourceWithIdle<State> extends AppSource<State> {
  readonly whenIdle?: () => Promise<void>;
}

export interface NativeRootCommit {
  readonly epoch: bigint;
  readonly root: UIElement;
  readonly viewport: UIViewport | null;
}

export interface NativeRootCommitSource {
  readonly subscribe: (listener: (commit: NativeRootCommit) => void) => () => void;
}

function nativeError(value: unknown): Error {
  return value instanceof Error
    ? value
    : new Error("native facade operation failed", { cause: value });
}

function nativeEvidence(
  artifacts: InputInteractionArtifactSnapshot,
  events: readonly SemanticEvent[],
): NativeInteractionEvidence {
  const targets = new Map<string, SemanticEventTarget>();
  for (const event of events) {
    const target = nativeEventTarget(event);
    if (target !== null) targets.set(target.node.toString(10), target);
  }
  return Object.freeze({
    sessionGeneration: artifacts.sessionGeneration,
    sceneRevision: artifacts.sceneRevision,
    targets: Object.freeze([...targets.values()]),
  });
}

function nativeEventTarget(event: SemanticEvent): SemanticEventTarget | null {
  switch (event.kind) {
    case "key":
    case "pointer":
    case "focus":
    case "command":
    case "diagnostic":
      return event.target;
    case "resize":
    case "lifecycle":
      return null;
  }
}

/**
 * Maintains a bounded native projection of a public source without exposing
 * the host package or mutation protocol in the public facade types. The
 * existing terminal host remains the physical input/output authority until a
 * native terminal boundary can replace it. Public source invalidations,
 * committed roots, and explicit viewport changes are mirrored into the native
 * projection. Native input is routed back through the TypeScript interaction
 * host, while native output is only delivered to the private output hook and
 * is never written implicitly.
 */
export class NativeFacadeBridge<State> {
  readonly #source: SourceWithIdle<State>;
  readonly #viewport: { columns: number; rows: number };
  readonly #committedViewport: { columns: number; rows: number };
  readonly #rootProvider: (() => UIElement | null) | undefined;
  readonly #rootCommitSource: NativeRootCommitSource | undefined;
  readonly #interaction: InputInteractionHost | undefined;
  readonly #routeGeneration: string | undefined;
  readonly #sessionFactory: () => NativeSessionHandle;
  readonly #onOutput: ((bytes: Uint8Array) => void | Promise<void>) | undefined;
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
  #notifySourceCommit: ((source: string) => void) | null = null;
  #disposed = false;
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
  #nativeRouteBridge: NativeInteractionRouteBridge | null = null;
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
    this.#sessionFactory = options.sessionFactory ?? createNativeSession;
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
      const reconciler = createComponentReconciler();
      this.#reconciler = reconciler;
      const routeBridge = this.#createRouteBridge();
      this.#nativeRouteBridge = routeBridge;
      const orchestrator = createNativeOrchestrator({
        session,
        source: this.#sourceBoundary,
        ...(routeBridge === null ? {} : { onInput: this.#routeNativeInput }),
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
            this.#nativeRootEpoch = this.#rootEpoch;
            this.#nativeViewportEpoch = this.#committedViewportEpoch;
            return reconciler.reconcile(root, new Map()).encoded;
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
      this.#publishCurrentEvidence();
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
    this.#backgroundPending = false;
    this.#pendingRootCommit = null;
    this.#removeRootCommit?.();
    this.#removeRootCommit = null;
    this.#nativeRouteBridge?.close();
    this.#nativeRouteBridge = null;
    try {
      await this.#rootCommitTail;
    } catch (error: unknown) {
      failures.push(error);
      this.#recordError(error);
    }
    try {
      this.#sourceBoundary.dispose();
    } catch (error: unknown) {
      failures.push(error);
      this.#recordError(error);
    }
    try {
      await this.#backgroundTail;
    } catch (error: unknown) {
      failures.push(error);
      this.#recordError(error);
    }
    try {
      await this.#outputTail;
    } catch (error: unknown) {
      failures.push(error);
      this.#recordError(error);
    }
    if (this.#outputFailure !== null) failures.push(this.#outputFailure);
    const orchestrator = this.#orchestrator;
    this.#orchestrator = null;
    try {
      if (orchestrator !== null) orchestrator.dispose();
      else this.#sourceBoundary.dispose();
    } catch (error: unknown) {
      failures.push(error);
      this.#recordError(error);
    }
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
    if (session !== null) {
      let disposed = false;
      try {
        disposed = session.isDisposed();
      } catch (error: unknown) {
        failures.push(error);
        this.#recordError(error);
      }
      if (!disposed) {
        try {
          session.dispose();
        } catch (error: unknown) {
          failures.push(error);
          this.#recordError(error);
        }
      }
    }
    this.#unsubscribe = null;
    this.#started = false;
    if (failures.length === 1) throw nativeError(failures[0]);
    if (failures.length > 1) {
      throw new AggregateError(failures, "native facade disposal failed");
    }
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

  #publishCurrentEvidence(): void {
    const routeBridge = this.#nativeRouteBridge;
    const interaction = this.#interaction;
    const artifacts = interaction?.artifacts;
    if (
      routeBridge === null ||
      interaction === undefined ||
      artifacts === undefined ||
      artifacts === null
    )
      return;
    const published = routeBridge.publish(nativeEvidence(artifacts, []));
    if (!published.ok) throw new Error(published.error.remedy);
  }

  readonly #routeNativeInput = async (batch: SemanticEventBatch): Promise<void> => {
    const routeBridge = this.#nativeRouteBridge;
    const interaction = this.#interaction;
    const artifacts = interaction?.artifacts;
    if (
      routeBridge === null ||
      interaction === undefined ||
      artifacts === undefined ||
      artifacts === null
    ) {
      throw new Error("native input arrived before the public interaction host was committed");
    }
    const published = routeBridge.publish(nativeEvidence(artifacts, batch.events));
    if (!published.ok) throw new Error(published.error.remedy);
    await routeBridge.onInput(batch);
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
    this.#publishCurrentEvidence();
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
      if (this.#onOutput !== undefined) await this.#onOutput(bytes);
    }
  }

  #assertHealthy(): void {
    const failure = this.#failure ?? this.#orchestrator?.lastError ?? null;
    if (failure === null) return;
    throw nativeError(failure);
  }

  #recordError(error: unknown): void {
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

/** Attach the bridge to every public lifecycle entry without changing its shape. */
export function attachNativeFacade<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
): SytuiApp<State> {
  return Object.freeze({
    get snapshot() {
      return app.snapshot;
    },
    interaction: app.interaction,
    capabilities: app.capabilities,
    keymap: app.keymap,
    styleEnvironment: app.styleEnvironment,
    get lastError() {
      return bridge.lastError ?? app.lastError;
    },
    start: async () => {
      let appStarted = false;
      try {
        const snapshot = await app.start();
        appStarted = true;
        await bridge.start();
        return snapshot;
      } catch (cause: unknown) {
        return closeAfterFailure(app, bridge, cause, undefined, appStarted);
      }
    },
    step: async () => {
      let appStarted = false;
      try {
        const receipt = await app.step();
        appStarted = true;
        await bridge.start();
        await bridge.flush();
        return receipt;
      } catch (cause: unknown) {
        return closeAfterFailure(app, bridge, cause, undefined, appStarted);
      }
    },
    run: async () => {
      let receipt: Awaited<ReturnType<SytuiApp<State>["run"]>> | null = null;
      let failure: unknown = null;
      let appStarted = false;
      try {
        await app.start();
        appStarted = true;
        await bridge.start();
        const appRun = app.run();
        receipt = await Promise.race([appRun, bridge.waitForFailure()]);
        await bridge.whenIdle();
      } catch (cause: unknown) {
        failure = cause;
      }
      let disposeFailure: unknown = null;
      try {
        await bridge.dispose();
      } catch (cause: unknown) {
        disposeFailure = cause;
      }
      if (failure !== null) {
        return closeAfterFailure(app, bridge, failure, disposeFailure, appStarted);
      }
      if (disposeFailure !== null) throw nativeError(disposeFailure);
      if (receipt === null) throw new Error("native facade run completed without a receipt");
      return receipt;
    },
    close: async () => closeWithBridge(app, bridge, "close"),
    invalidate: async () => {
      let appStarted = false;
      try {
        const receipt = await app.invalidate();
        appStarted = true;
        await bridge.flush();
        return receipt;
      } catch (cause: unknown) {
        return closeAfterFailure(app, bridge, cause, undefined, appStarted);
      }
    },
    whenIdle: async () => {
      try {
        await app.whenIdle();
        await bridge.whenIdle();
      } catch (cause: unknown) {
        return closeAfterFailure(app, bridge, cause, undefined, true);
      }
    },
    dispose: async () => closeWithBridge(app, bridge, "dispose"),
  });
}

async function closeWithBridge<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  operationName: "close" | "dispose",
): Promise<Awaited<ReturnType<SytuiApp<State>["close"]>>> {
  const failures: unknown[] = [];
  let appOperation: Promise<Awaited<ReturnType<SytuiApp<State>["close"]>>> | undefined;
  try {
    appOperation = operationName === "close" ? app.close() : app.dispose();
  } catch (cause: unknown) {
    failures.push(cause);
  }
  let bridgeOperation: Promise<void> | undefined;
  try {
    bridgeOperation = bridge.dispose();
  } catch (cause: unknown) {
    failures.push(cause);
  }
  let report: Awaited<ReturnType<SytuiApp<State>["close"]>> | undefined;
  if (appOperation !== undefined) {
    try {
      report = await appOperation;
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (bridgeOperation !== undefined) {
    try {
      await bridgeOperation;
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (bridge.lastError !== null && !failures.includes(bridge.lastError)) {
    failures.push(bridge.lastError);
  }
  if (report === undefined && failures.length === 0) {
    throw new Error("native facade close completed without a report");
  }
  if (failures.length === 1) throw nativeError(failures[0]);
  if (failures.length > 1) throw new AggregateError(failures, "native facade close failed");
  if (report === undefined) throw new Error("native facade close completed without a report");
  return report;
}

async function closeAfterFailure<State>(
  app: SytuiApp<State>,
  bridge: NativeFacadeBridge<State>,
  primary: unknown,
  priorCleanupFailure?: unknown,
  cleanupApp = false,
): Promise<never> {
  const failures: unknown[] = [primary];
  if (priorCleanupFailure !== undefined && priorCleanupFailure !== null) {
    failures.push(priorCleanupFailure);
  }
  try {
    await bridge.dispose();
  } catch (cause: unknown) {
    failures.push(cause);
  }
  try {
    if (cleanupApp && app.snapshot.state !== "closed") {
      const report = await app.dispose();
      if (report.outcome !== "closed") {
        failures.push(new Error(`native facade app cleanup ended ${report.outcome}`));
      }
    }
  } catch (cause: unknown) {
    failures.push(cause);
  }
  if (failures.length === 1) throw nativeError(failures[0]);
  throw new AggregateError(failures, "native facade failed");
}

export function trackNativeRoot(renderRoot: SytuiRenderRoot): Readonly<{
  readonly renderRoot: SytuiRenderRoot;
  readonly rootProvider: () => UIElement | null;
  readonly subscribe: NativeRootCommitSource["subscribe"];
}> {
  let latestRoot: UIElement | null = null;
  let renderSequence = 0;
  let committedSequence = 0;
  let commitEpoch = 0n;
  const listeners = new Set<(commit: NativeRootCommit) => void>();
  const trackedRoot = (root: UIElement, context: SytuiRenderContext): SytuiRenderOutput => {
    const sequence = ++renderSequence;
    const output = renderRoot(root, context);
    return Object.freeze({
      ...output,
      onCommit: (): void => {
        output.onCommit?.();
        if (sequence <= committedSequence) return;
        committedSequence = sequence;
        latestRoot = root;
        commitEpoch += 1n;
        const commit = Object.freeze({
          epoch: commitEpoch,
          root,
          viewport: context.interaction.viewport,
        });
        for (const listener of listeners) listener(commit);
      },
    });
  };
  return Object.freeze({
    renderRoot: trackedRoot,
    rootProvider: () => latestRoot,
    subscribe: (listener): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  });
}

export function attachNativeBridge<State>(
  app: SytuiApp<State>,
  source: AppSource<State>,
  viewport: UIViewport,
  rootProvider: () => UIElement | null,
): SytuiApp<State> {
  return attachNativeFacade(app, createNativeFacadeBridge({ source, viewport, rootProvider }));
}

export type { NativeFacadeBridgeOptions };
