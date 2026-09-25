import type { NativeOutputProfile, NativeSessionHandle } from "@sytui/host-node";
import type { StyleEnvironment } from "@sytui/core";
import type { NativeFacadeBridgeOptions } from "./native-facade-options.ts";
import { NativeFacadeCapabilities } from "./native-facade-capabilities.ts";
import { NativeFacadeOperations } from "./native-facade-operations.ts";
import { NativeFacadeRuntime } from "./native-facade-construction.ts";
import { attachNativeFacade } from "./native-facade-lifecycle.ts";

/**
 * Maintains a bounded native projection of a public source without exposing
 * the host package or mutation protocol in the public facade types. The
 * terminal host remains the injected stream and lifecycle authority: it reads
 * input, observes resize, manages listeners and signals, and closes the host
 * boundary. The native session owns admitted input parsing, terminal modes,
 * and native frame output. Public source invalidations, committed roots, and
 * viewport changes mirror into the native projection. Semantic input routes
 * through the interaction host while native output either reaches the host's
 * sole physical writer or stays native-owned.
 */
export class NativeFacadeBridge<State> {
  readonly #runtime: NativeFacadeRuntime<State>;
  readonly #capabilities: NativeFacadeCapabilities<State>;
  readonly #operations: NativeFacadeOperations<State>;

  constructor(options: NativeFacadeBridgeOptions<State>) {
    this.#runtime = new NativeFacadeRuntime(options);
    this.#capabilities = new NativeFacadeCapabilities(this.#runtime, this);
    this.#operations = new NativeFacadeOperations(this.#runtime, this.#capabilities, this);
  }

  get started(): boolean {
    return this.#runtime.started;
  }

  get disposed(): boolean {
    return this.#runtime.disposed;
  }

  get lastError(): unknown {
    return this.#runtime.lastError;
  }

  get session(): NativeSessionHandle | null {
    return this.#runtime.session;
  }

  setStyleEnvironment(styleEnvironment: StyleEnvironment): void {
    this.#capabilities.setStyleEnvironment(styleEnvironment);
  }

  setOutputProfile(profile: NativeOutputProfile): void {
    this.#capabilities.setOutputProfile(profile);
  }

  prepare(): void {
    this.#capabilities.prepare();
  }

  hostClosed(): void {
    this.#capabilities.hostClosed();
  }

  waitForFailure(): Promise<never> {
    return this.#capabilities.waitForFailure();
  }

  async start(): Promise<void> {
    return this.#operations.start();
  }

  async flush(): Promise<void> {
    return this.#operations.flush();
  }

  async whenIdle(): Promise<void> {
    return this.#operations.whenIdle();
  }

  forceNativeFullFrameAfterNextRoot(): void {
    this.#operations.forceNativeFullFrameAfterNextRoot();
  }

  resize(columns: number, rows: number): void {
    this.#operations.resize(columns, rows);
  }

  async dispose(): Promise<void> {
    return this.#operations.dispose();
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
