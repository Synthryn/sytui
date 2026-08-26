import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type HostEngineKind = "native" | "typescript";

export interface HostEngineSelectionOptions {
  readonly engine?: HostEngineKind;
  readonly allowTypeScriptEngine?: boolean;
}

export interface NativeLoaderOptions {
  readonly artifactPath?: string | URL;
}

export interface NativeCommitAcknowledgement {
  readonly accepted: boolean;
  readonly transaction: string;
  readonly queued: number;
  readonly woke: boolean;
}

export interface NativeSemanticEvent {
  readonly kind: "commit";
  readonly transaction: string;
  readonly nodeCount: number;
}

export interface NativeResizeAcknowledgement {
  readonly columns: number;
  readonly rows: number;
  readonly sequence: string;
  readonly woke: boolean;
}

export interface NativeSessionDiagnostics {
  readonly disposed: boolean;
  readonly pendingEvents: number;
  readonly pendingInputEvents: number;
  readonly pendingOutputBytes: number;
  readonly wakeCount: number;
  readonly lastFrameRevision: string | null;
}

export interface NativeSessionHandle {
  dispose(): void;
  close(): void;
  isDisposed(): boolean;
  commit(bytes: Uint8Array): NativeCommitAcknowledgement;
  drainEvents(maximum: number): readonly NativeSemanticEvent[];
  pendingEvents(): number;
  feedInput(bytes: Uint8Array): number;
  drainInputEvents(maximum: number): Uint8Array;
  pendingInputEvents(): number;
  resize(columns: number, rows: number): NativeResizeAcknowledgement;
  drainOutput(maximum: number): Uint8Array;
  pendingOutput(): number;
  lastFrameRevision(): string | null;
  diagnostics(): NativeSessionDiagnostics;
  setWakeHandler(handler: (() => void) | null): void;
  wakeCount(): number;
}

export interface NativeBinding {
  readonly NativeSession: new () => NativeSessionHandle;
  readonly create: () => NativeSessionHandle;
}

export interface NativeBuildConfiguration {
  readonly artifact: "dist/native/sytui-napi.node";
  readonly crate: "sytui-napi";
  readonly packageName: "@sytui/host-node";
}

export const NATIVE_BUILD_CONFIGURATION = Object.freeze({
  artifact: "dist/native/sytui-napi.node",
  crate: "sytui-napi",
  packageName: "@sytui/host-node",
} satisfies NativeBuildConfiguration);

export type NativeLoaderErrorCode =
  | "SYTUI_NATIVE_ARTIFACT_INVALID"
  | "SYTUI_NATIVE_ARTIFACT_MISSING"
  | "SYTUI_NATIVE_ENGINE_MIGRATION_ONLY"
  | "SYTUI_NATIVE_LOAD_FAILED";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_NATIVE_ARTIFACT = join(PACKAGE_ROOT, NATIVE_BUILD_CONFIGURATION.artifact);
const requireNative = createRequire(import.meta.url);

export class NativeLoaderError extends Error {
  readonly code: NativeLoaderErrorCode;
  readonly artifactPath: string | null;

  constructor(code: NativeLoaderErrorCode, message: string, artifactPath: string | null = null) {
    super(`${code}: ${message}`);
    this.name = "NativeLoaderError";
    this.code = code;
    this.artifactPath = artifactPath;
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function nativeBytes(value: unknown, operation: string, artifactPath: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `the artifact returned a non-byte result for ${operation}`,
      artifactPath,
    );
  }
  return new Uint8Array(value);
}

interface NativeSessionConstructor {
  new (): unknown;
}

interface NativeBindingCandidate extends Readonly<Record<string, unknown>> {
  readonly NativeSession: NativeSessionConstructor;
  readonly create: (...args: readonly unknown[]) => unknown;
}

interface NativeSessionValue extends Readonly<Record<string, unknown>> {
  readonly dispose: (...args: readonly unknown[]) => unknown;
  readonly isDisposed: (...args: readonly unknown[]) => unknown;
  readonly commit: (...args: readonly unknown[]) => unknown;
  readonly drainEvents: (...args: readonly unknown[]) => unknown;
  readonly pendingEvents: (...args: readonly unknown[]) => unknown;
  readonly feedInput: (...args: readonly unknown[]) => unknown;
  readonly drainInputEvents: (...args: readonly unknown[]) => unknown;
  readonly pendingInputEvents: (...args: readonly unknown[]) => unknown;
  readonly resize: (...args: readonly unknown[]) => unknown;
  readonly drainOutput: (...args: readonly unknown[]) => unknown;
  readonly pendingOutput: (...args: readonly unknown[]) => unknown;
  readonly lastFrameRevision: (...args: readonly unknown[]) => unknown;
  readonly setWakeHandler: (...args: readonly unknown[]) => unknown;
  readonly wakeCount: (...args: readonly unknown[]) => unknown;
}

function isNativeSessionConstructor(value: unknown): value is NativeSessionConstructor {
  return typeof value === "function";
}

function isNativeBindingCandidate(
  value: Readonly<Record<string, unknown>>,
): value is NativeBindingCandidate {
  return isFunction(value.create) && isNativeSessionConstructor(value.NativeSession);
}

function bindingCandidate(value: unknown): NativeBindingCandidate | null {
  if (!isRecord(value)) return null;
  if (isNativeBindingCandidate(value)) return value;
  const defaultValue = value.default;
  if (isRecord(defaultValue) && isNativeBindingCandidate(defaultValue)) {
    return defaultValue;
  }
  return null;
}

function assertNativeSessionValue(
  value: unknown,
  artifactPath: string,
): asserts value is NativeSessionValue {
  if (
    !isRecord(value) ||
    !isFunction(value.dispose) ||
    !isFunction(value.isDisposed) ||
    !isFunction(value.commit) ||
    !isFunction(value.drainEvents) ||
    !isFunction(value.pendingEvents) ||
    !isFunction(value.feedInput) ||
    !isFunction(value.drainInputEvents) ||
    !isFunction(value.pendingInputEvents) ||
    !isFunction(value.resize) ||
    !isFunction(value.drainOutput) ||
    !isFunction(value.pendingOutput) ||
    !isFunction(value.lastFrameRevision) ||
    !isFunction(value.setWakeHandler) ||
    !isFunction(value.wakeCount)
  ) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned a value without the native session methods",
      artifactPath,
    );
  }
}

function nativeSessionHandle(value: unknown, artifactPath: string): NativeSessionHandle {
  assertNativeSessionValue(value, artifactPath);
  const dispose = value.dispose;
  const isDisposed = value.isDisposed;
  const commit = value.commit;
  const drainEvents = value.drainEvents;
  const pendingEvents = value.pendingEvents;
  const feedInput = value.feedInput;
  const drainInputEvents = value.drainInputEvents;
  const pendingInputEvents = value.pendingInputEvents;
  const resize = value.resize;
  const drainOutput = value.drainOutput;
  const pendingOutput = value.pendingOutput;
  const lastFrameRevision = value.lastFrameRevision;
  const setWakeHandler = value.setWakeHandler;
  const wakeCount = value.wakeCount;
  let disposed = false;
  let wakeHandler: (() => void) | null = null;
  const guardedWakeHandler = (): void => {
    if (!disposed) wakeHandler?.();
  };
  return Object.freeze({
    dispose() {
      dispose.call(value);
      disposed = true;
    },
    close() {
      dispose.call(value);
      disposed = true;
    },
    isDisposed() {
      const result: unknown = isDisposed.call(value);
      if (typeof result !== "boolean") {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned a non-boolean disposal state",
          artifactPath,
        );
      }
      return result;
    },
    commit(bytes: Uint8Array): NativeCommitAcknowledgement {
      const result: unknown = commit.call(value, bytes);
      if (!isRecord(result) || typeof result.accepted !== "boolean") {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid commit acknowledgement",
          artifactPath,
        );
      }
      const transaction = result.transaction;
      const queued = result.queued;
      const woke = result.woke;
      if (
        typeof transaction !== "string" ||
        typeof queued !== "number" ||
        !Number.isSafeInteger(queued) ||
        queued < 0 ||
        typeof woke !== "boolean"
      ) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned malformed commit acknowledgement fields",
          artifactPath,
        );
      }
      return Object.freeze({ accepted: result.accepted, transaction, queued, woke });
    },
    drainEvents(maximum: number): readonly NativeSemanticEvent[] {
      const result: unknown = drainEvents.call(value, maximum);
      if (!Array.isArray(result)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned a non-array event drain result",
          artifactPath,
        );
      }
      return Object.freeze(
        result.map((event: unknown) => {
          const nodeCount = isRecord(event) ? (event.node_count ?? event.nodeCount) : undefined;
          if (
            !isRecord(event) ||
            event.kind !== "commit" ||
            typeof event.transaction !== "string" ||
            typeof nodeCount !== "number" ||
            !Number.isSafeInteger(nodeCount) ||
            nodeCount < 0
          ) {
            throw new NativeLoaderError(
              "SYTUI_NATIVE_ARTIFACT_INVALID",
              "the artifact returned a malformed semantic event",
              artifactPath,
            );
          }
          return Object.freeze({
            kind: "commit" as const,
            transaction: event.transaction,
            nodeCount,
          });
        }),
      );
    },
    pendingEvents(): number {
      const result: unknown = pendingEvents.call(value);
      if (typeof result !== "number" || !Number.isSafeInteger(result) || result < 0) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid pending event count",
          artifactPath,
        );
      }
      return result;
    },
    feedInput(bytes: Uint8Array): number {
      const result: unknown = feedInput.call(value, bytes);
      if (!isSafeCount(result)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid admitted input count",
          artifactPath,
        );
      }
      return result;
    },
    drainInputEvents(maximum: number): Uint8Array {
      const result: unknown = drainInputEvents.call(value, maximum);
      return nativeBytes(result, "input event drain", artifactPath);
    },
    pendingInputEvents(): number {
      const result: unknown = pendingInputEvents.call(value);
      if (!isSafeCount(result)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid pending input count",
          artifactPath,
        );
      }
      return result;
    },
    resize(columns: number, rows: number): NativeResizeAcknowledgement {
      const result: unknown = resize.call(value, columns, rows);
      if (!isRecord(result)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid resize acknowledgement",
          artifactPath,
        );
      }
      const admittedColumns = result.columns;
      const admittedRows = result.rows;
      const sequence = result.sequence;
      const woke = result.woke;
      if (
        !isSafeCount(admittedColumns) ||
        !isSafeCount(admittedRows) ||
        admittedColumns === 0 ||
        admittedRows === 0 ||
        typeof sequence !== "string" ||
        typeof woke !== "boolean"
      ) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned malformed resize acknowledgement fields",
          artifactPath,
        );
      }
      return Object.freeze({
        columns: admittedColumns,
        rows: admittedRows,
        sequence,
        woke,
      });
    },
    drainOutput(maximum: number): Uint8Array {
      const result: unknown = drainOutput.call(value, maximum);
      return nativeBytes(result, "terminal output drain", artifactPath);
    },
    pendingOutput(): number {
      const result: unknown = pendingOutput.call(value);
      if (!isSafeCount(result)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid pending output count",
          artifactPath,
        );
      }
      return result;
    },
    lastFrameRevision(): string | null {
      const result: unknown = lastFrameRevision.call(value);
      if (result !== null && typeof result !== "string") {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid last frame revision",
          artifactPath,
        );
      }
      return result;
    },
    diagnostics(): NativeSessionDiagnostics {
      if (disposed || isDisposed.call(value) === true) {
        return Object.freeze({
          disposed: true,
          pendingEvents: 0,
          pendingInputEvents: 0,
          pendingOutputBytes: 0,
          wakeCount: 0,
          lastFrameRevision: null,
        });
      }
      return Object.freeze({
        disposed: false,
        pendingEvents: this.pendingEvents(),
        pendingInputEvents: this.pendingInputEvents(),
        pendingOutputBytes: this.pendingOutput(),
        wakeCount: this.wakeCount(),
        lastFrameRevision: this.lastFrameRevision(),
      });
    },
    setWakeHandler(handler: (() => void) | null): void {
      setWakeHandler.call(value, handler === null ? null : guardedWakeHandler);
      wakeHandler = handler;
    },
    wakeCount(): number {
      const result: unknown = wakeCount.call(value);
      if (typeof result !== "number" || !Number.isSafeInteger(result) || result < 0) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid wake count",
          artifactPath,
        );
      }
      return result;
    },
  });
}

function asNativeBinding(value: unknown, artifactPath: string): NativeBinding {
  const candidate = bindingCandidate(value);
  if (candidate === null) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact did not expose create and NativeSession Node-API exports",
      artifactPath,
    );
  }
  const create = candidate.create;
  const nativeSessionConstructor = candidate.NativeSession;
  return Object.freeze({
    NativeSession: class LoadedNativeSession implements NativeSessionHandle {
      readonly #handle: NativeSessionHandle;

      constructor() {
        this.#handle = nativeSessionHandle(new nativeSessionConstructor(), artifactPath);
      }

      dispose(): void {
        this.#handle.dispose();
      }

      close(): void {
        this.#handle.close();
      }

      isDisposed(): boolean {
        return this.#handle.isDisposed();
      }

      commit(bytes: Uint8Array): NativeCommitAcknowledgement {
        return this.#handle.commit(bytes);
      }

      drainEvents(maximum: number): readonly NativeSemanticEvent[] {
        return this.#handle.drainEvents(maximum);
      }

      pendingEvents(): number {
        return this.#handle.pendingEvents();
      }

      feedInput(bytes: Uint8Array): number {
        return this.#handle.feedInput(bytes);
      }

      drainInputEvents(maximum: number): Uint8Array {
        return this.#handle.drainInputEvents(maximum);
      }

      pendingInputEvents(): number {
        return this.#handle.pendingInputEvents();
      }

      resize(columns: number, rows: number): NativeResizeAcknowledgement {
        return this.#handle.resize(columns, rows);
      }

      drainOutput(maximum: number): Uint8Array {
        return this.#handle.drainOutput(maximum);
      }

      pendingOutput(): number {
        return this.#handle.pendingOutput();
      }

      lastFrameRevision(): string | null {
        return this.#handle.lastFrameRevision();
      }

      diagnostics(): NativeSessionDiagnostics {
        return this.#handle.diagnostics();
      }

      setWakeHandler(handler: (() => void) | null): void {
        this.#handle.setWakeHandler(handler);
      }

      wakeCount(): number {
        return this.#handle.wakeCount();
      }
    },
    create: () => nativeSessionHandle(create.call(null), artifactPath),
  });
}

export function resolveNativeArtifactPath(artifactPath?: string | URL): string {
  if (artifactPath === undefined) return DEFAULT_NATIVE_ARTIFACT;
  if (artifactPath instanceof URL) {
    if (artifactPath.protocol !== "file:") {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native artifact URL must use the file protocol",
      );
    }
    return fileURLToPath(artifactPath);
  }
  return isAbsolute(artifactPath) ? artifactPath : resolve(PACKAGE_ROOT, artifactPath);
}

export function nativeArtifactUrl(artifactPath?: string | URL): URL {
  return pathToFileURL(resolveNativeArtifactPath(artifactPath));
}

export function loadNativeBinding(options: NativeLoaderOptions = {}): NativeBinding {
  const artifactPath = resolveNativeArtifactPath(options.artifactPath);
  if (!existsSync(artifactPath)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_MISSING",
      "build the host package before loading its native artifact",
      artifactPath,
    );
  }
  let loaded: unknown;
  try {
    loaded = requireNative(artifactPath);
  } catch (cause: unknown) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_LOAD_FAILED",
      cause instanceof Error ? cause.message : "Node-API failed to load the artifact",
      artifactPath,
    );
  }
  return asNativeBinding(loaded, artifactPath);
}

export function createNativeSession(options: NativeLoaderOptions = {}): NativeSessionHandle {
  return loadNativeBinding(options).create();
}

export function selectHostEngine(options: HostEngineSelectionOptions = {}): HostEngineKind {
  const engine = options.engine ?? "native";
  if (engine === "typescript" && options.allowTypeScriptEngine !== true) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ENGINE_MIGRATION_ONLY",
      "the TypeScript engine is available only to explicitly opted-in migration tests",
    );
  }
  return engine;
}
