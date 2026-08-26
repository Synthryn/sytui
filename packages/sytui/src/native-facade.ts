import {
  createNativeOrchestrator,
  createNativeSession,
  type NativeOrchestratorSource,
  type NativeOrchestratorSourceCommit,
  type NativeSessionHandle,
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
  readonly sessionFactory?: () => NativeSessionHandle;
  readonly onOutput?: (bytes: Uint8Array) => void | Promise<void>;
  readonly onError?: (error: unknown) => void | Promise<void>;
}

type NativeFacadeSource = NativeOrchestratorSource;

/**
 * Connects a public source to the native retained tree without exposing the
 * host package or mutation protocol in the public facade types.
 */
export class NativeFacadeBridge<State> {
  readonly #source: AppSource<State>;
  readonly #viewport: { columns: number; rows: number };
  readonly #rootProvider: (() => UIElement | null) | undefined;
  readonly #sessionFactory: () => NativeSessionHandle;
  readonly #onOutput: ((bytes: Uint8Array) => void | Promise<void>) | undefined;
  readonly #onError: ((error: unknown) => void | Promise<void>) | undefined;
  readonly #sourceBoundary: NativeFacadeSource;
  #session: NativeSessionHandle | null = null;
  #orchestrator: ReturnType<typeof createNativeOrchestrator> | null = null;
  #unsubscribe: (() => void) | null = null;
  #startOperation: Promise<void> | null = null;
  #disposed = false;
  #started = false;
  #revision = 0n;
  #lastError: unknown = null;

  constructor(options: NativeFacadeBridgeOptions<State>) {
    this.#source = options.source;
    this.#viewport = { columns: options.viewport.columns, rows: options.viewport.rows };
    this.#rootProvider = options.rootProvider;
    this.#sessionFactory = options.sessionFactory ?? createNativeSession;
    this.#onOutput = options.onOutput;
    this.#onError = options.onError;
    let notify: ((commit: NativeOrchestratorSourceCommit) => void) | null = null;
    this.#sourceBoundary = {
      subscribe: (listener) => {
        notify = listener;
        const unsubscribe = this.#source.subscribe(() => {
          this.#revision += 1n;
          notify?.({
            revision: this.#revision,
            changes: Object.freeze([{ kind: "source", source: "public" }]),
          });
        });
        this.#unsubscribe = unsubscribe;
        return () => {
          unsubscribe();
          this.#unsubscribe = null;
          notify = null;
        };
      },
      whenIdle: () => Promise.resolve(),
      dispose: () => {
        this.#unsubscribe?.();
        this.#unsubscribe = null;
        notify = null;
      },
    };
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

  async start(): Promise<void> {
    if (this.#disposed) throw new Error("native facade bridge is disposed");
    if (this.#started) return;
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
    if (!this.#started || this.#orchestrator === null || this.#session === null) return;
    await this.#orchestrator.flush();
    await this.#drainOutput();
  }

  whenIdle(): Promise<void> {
    const orchestrator = this.#orchestrator;
    return orchestrator === null ? Promise.resolve() : orchestrator.whenIdle();
  }

  resize(columns: number, rows: number): void {
    if (this.#disposed) return;
    this.#viewport.columns = columns;
    this.#viewport.rows = rows;
    this.#orchestrator?.resize(columns, rows);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    const orchestrator = this.#orchestrator;
    this.#orchestrator = null;
    try {
      orchestrator?.dispose();
    } catch (error: unknown) {
      this.#recordError(error);
    }
    this.#session = null;
  }

  async #start(): Promise<void> {
    const session = this.#sessionFactory();
    const reconciler = createComponentReconciler();
    const orchestrator = createNativeOrchestrator({
      session,
      source: this.#sourceBoundary,
      reconciler: {
        reconcile: (_reason) => {
          const root =
            this.#rootProvider?.() ??
            this.#source.render(this.#source.getSnapshot(), {
              viewport: Object.freeze({ ...this.#viewport }),
            });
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
    this.#session = session;
    this.#orchestrator = orchestrator;
    this.#started = true;
    try {
      await orchestrator.flush();
      await this.#drainOutput();
    } catch (error: unknown) {
      this.#recordError(error);
      this.dispose();
      throw error;
    }
  }

  async #drainOutput(): Promise<void> {
    const session = this.#session;
    if (session === null) return;
    while (session.pendingOutput() > 0) {
      const bytes = session.drainOutput(session.pendingOutput());
      if (bytes.byteLength === 0) break;
      if (this.#onOutput === undefined) continue;
      await this.#onOutput(bytes);
    }
  }

  #recordError(error: unknown): void {
    this.#lastError = error;
    if (this.#onError === undefined) return;
    try {
      const result = this.#onError(error);
      if (result !== undefined) void this.#observeReporter(result);
    } catch (cause: unknown) {
      this.#lastError = cause;
    }
  }

  async #observeReporter(result: Promise<void>): Promise<void> {
    try {
      await result;
    } catch (cause: unknown) {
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
      try {
        const snapshot = await app.start();
        await bridge.start();
        return snapshot;
      } catch (cause: unknown) {
        bridge.dispose();
        throw cause;
      }
    },
    step: async () => {
      const receipt = await app.step();
      await bridge.start();
      return receipt;
    },
    run: async () => {
      await app.start();
      await bridge.start();
      try {
        return await app.run();
      } finally {
        bridge.dispose();
      }
    },
    close: async () => {
      bridge.dispose();
      return app.close();
    },
    invalidate: async () => {
      const receipt = await app.invalidate();
      await bridge.flush();
      return receipt;
    },
    whenIdle: async () => {
      await app.whenIdle();
      await bridge.whenIdle();
    },
    dispose: async () => {
      bridge.dispose();
      return app.dispose();
    },
  });
}

export function trackNativeRoot(renderRoot: SytuiRenderRoot): Readonly<{
  readonly renderRoot: SytuiRenderRoot;
  readonly rootProvider: () => UIElement | null;
}> {
  let latestRoot: UIElement | null = null;
  const trackedRoot = (root: UIElement, context: SytuiRenderContext): SytuiRenderOutput => {
    latestRoot = root;
    return renderRoot(root, context);
  };
  return Object.freeze({
    renderRoot: trackedRoot,
    rootProvider: () => latestRoot,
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
