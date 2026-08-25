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

export interface NativeSessionHandle {
  dispose(): void;
  isDisposed(): boolean;
  commit(bytes: Uint8Array): NativeCommitAcknowledgement;
  drainEvents(maximum: number): readonly NativeSemanticEvent[];
  pendingEvents(): number;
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
  const setWakeHandler = value.setWakeHandler;
  const wakeCount = value.wakeCount;
  let disposed = false;
  let wakeHandler: (() => void) | null = null;
  const guardedWakeHandler = (): void => {
    if (!disposed) wakeHandler?.();
  };
  return Object.freeze({
    dispose() {
      disposed = true;
      dispose.call(value);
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
    setWakeHandler(handler: (() => void) | null): void {
      wakeHandler = handler;
      setWakeHandler.call(value, handler === null ? null : guardedWakeHandler);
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
