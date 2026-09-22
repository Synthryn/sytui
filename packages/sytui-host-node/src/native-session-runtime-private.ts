import { registerCustomSurfaceNativeSession } from "@sytui/core/_private/custom-surface";
import { bindNativePaintSession } from "./native-custom-paint-session.ts";
import { nativeSurfaceAdapter } from "./native-custom-surface-session.ts";
import { recoverNativePixelSurfaceSession } from "./native-pixel-surface-private.ts";
import { bindNativePixelSurfaceSession } from "./native-pixel-surface-session.ts";
import { invalidNativeArtifact, NativeLoaderError } from "./native-loader-error.ts";
import {
  freezeNativeArtifactValue,
  type NativeArtifactIdentity,
} from "./native-artifact-identity.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import {
  assertNativeSessionValue,
  isFunction,
  nativeCount,
  nativeOptionalSessionMethods,
  nativeRequiredSessionMethods,
} from "./native-session-adapter.ts";
import type { NativeSessionDiagnostics, NativeSessionHandle } from "./native-public-types.ts";

const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const freeze = Object.freeze;
const LOADED_NATIVE_SESSION_IDENTITIES = new WeakSet<object>();
export type NativeSessionOptionalInputCapabilities = Pick<
  NativeSessionHandle,
  "pendingInputDeadline" | "advanceInput" | "eof" | "signal" | "composition"
>;
const LOADED_NATIVE_SESSION_OPTIONAL_INPUT_CAPABILITIES = new WeakMap<
  object,
  NativeSessionOptionalInputCapabilities
>();

export const isLoadedNativeSession = (value: unknown): value is NativeSessionHandle =>
  typeof value === "object" && value !== null && LOADED_NATIVE_SESSION_IDENTITIES.has(value);

export function registerLoadedNativeSession(value: object): void {
  if (LOADED_NATIVE_SESSION_IDENTITIES.has(value)) return;
  LOADED_NATIVE_SESSION_IDENTITIES.add(value);
  if (!LOADED_NATIVE_SESSION_OPTIONAL_INPUT_CAPABILITIES.has(value)) {
    LOADED_NATIVE_SESSION_OPTIONAL_INPUT_CAPABILITIES.set(
      value,
      snapshotNativeSessionOptionalInputCapabilities(value),
    );
  }
}

export function nativeSessionOptionalInputCapabilities(
  value: object,
): NativeSessionOptionalInputCapabilities {
  const existing = LOADED_NATIVE_SESSION_OPTIONAL_INPUT_CAPABILITIES.get(value);
  if (existing !== undefined) return existing;
  const snapshot = snapshotNativeSessionOptionalInputCapabilities(value);
  LOADED_NATIVE_SESSION_OPTIONAL_INPUT_CAPABILITIES.set(value, snapshot);
  return snapshot;
}

function snapshotNativeSessionOptionalInputCapabilities(
  value: object,
): NativeSessionOptionalInputCapabilities {
  const pendingInputDeadline = ownCallableMethod(value, "pendingInputDeadline");
  const advanceInput = ownCallableMethod(value, "advanceInput");
  const eof = ownCallableMethod(value, "eof");
  const signal = ownCallableMethod(value, "signal");
  const composition = ownCallableMethod(value, "composition");
  return freeze({
    ...(pendingInputDeadline === undefined ? {} : { pendingInputDeadline }),
    ...(advanceInput === undefined ? {} : { advanceInput }),
    ...(eof === undefined ? {} : { eof }),
    ...(signal === undefined ? {} : { signal }),
    ...(composition === undefined ? {} : { composition }),
  });
}

function ownCallableMethod<Name extends keyof NativeSessionOptionalInputCapabilities>(
  value: object,
  name: Name,
): NonNullable<NativeSessionOptionalInputCapabilities[Name]> | undefined;
function ownCallableMethod(
  value: object,
  name: string,
): ((...args: readonly unknown[]) => unknown) | undefined {
  try {
    const descriptor = getOwnPropertyDescriptor(value, name);
    if (descriptor === undefined || !("value" in descriptor)) return undefined;
    const candidate: unknown = descriptor.value;
    return isCallable(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

function isCallable(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

const nativeCustomSurfaceDisposedError = (): NativeLoaderError =>
  new NativeLoaderError("SYTUI_NATIVE_API_UNSUPPORTED", "the native session is already disposed");

export function nativeSessionHandle(
  value: unknown,
  artifactPath: string,
  artifactIdentity?: NativeArtifactIdentity,
  headless = false,
): NativeSessionHandle {
  assertNativeSessionValue(value, artifactPath, invalidNativeArtifact);
  const { setWakeHandler, wakeCount } = value;
  const state = {
    disposed: false,
    disposing: false,
    wakeHandler: null as (() => void) | null,
  };
  let handle: NativeSessionHandle | undefined;
  const receiverGuard: NativeSessionReceiverGuard = (receiver: unknown): void => {
    if (receiver !== handle) {
      throw new TypeError("native session method called with an invalid receiver");
    }
  };
  const guardedWakeHandler = (): void => {
    if (!state.disposed) state.wakeHandler?.();
  };
  const createdHandle: NativeSessionHandle = {
    headless,
    ...nativeOptionalSessionMethods(value, artifactPath, receiverGuard, invalidNativeArtifact),
    ...nativeRequiredSessionMethods(
      value,
      artifactPath,
      receiverGuard,
      state,
      () => recoverNativePixelSurfaceSession(handle),
      invalidNativeArtifact,
    ),
    diagnostics(this: NativeSessionHandle): NativeSessionDiagnostics {
      receiverGuard(this);
      if (state.disposed || this.isDisposed()) {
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
    setWakeHandler(this: unknown, handler: (() => void) | null): void {
      receiverGuard(this);
      if (handler !== null && !isFunction(handler)) throw new TypeError("invalid wake handler");
      setWakeHandler.call(value, handler === null ? null : guardedWakeHandler);
      state.wakeHandler = handler;
    },
    wakeCount(this: unknown): number {
      receiverGuard(this);
      return nativeCount(wakeCount.call(value), "wake count", artifactPath, invalidNativeArtifact);
    },
  };
  handle = createdHandle;
  nativeSurfaceAdapter(
    createdHandle,
    value,
    artifactPath,
    () => state.disposed,
    invalidNativeArtifact,
    nativeCustomSurfaceDisposedError,
    registerCustomSurfaceNativeSession,
  );
  bindNativePaintSession(createdHandle, value, artifactPath, () => state.disposed);
  bindNativePixelSurfaceSession(
    createdHandle,
    value,
    artifactPath,
    () => state.disposed,
    invalidNativeArtifact,
    nativeCustomSurfaceDisposedError,
  );
  registerLoadedNativeSession(createdHandle);
  return freezeNativeArtifactValue(createdHandle, artifactIdentity, receiverGuard);
}
