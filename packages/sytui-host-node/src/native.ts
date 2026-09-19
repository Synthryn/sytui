import { registerCustomSurfaceNativeSession } from "@sytui/core/_private/custom-surface";
import { bindNativePaintSession } from "./native-custom-paint-session.ts";
import { nativeSurfaceAdapter } from "./native-custom-surface-session.ts";
import { recoverNativePixelSurfaceSession } from "./native-pixel-surface-private.ts";
import { bindNativePixelSurfaceSession } from "./native-pixel-surface-session.ts";
import { markNativeLoaderError } from "./native-loader-error.ts";
import {
  freezeNativeArtifactValue,
  type NativeArtifactIdentity,
} from "./native-artifact-identity.ts";
import {
  loadedNativeCustomPaintRegistry,
  loadedNativeCleanupJournalBinding,
  loadedNativeMotionAuthoring,
  loadedNativeRetirementBinding,
  loadedNativeSession,
  loadedNativeStyleRegistryBinding,
} from "./native-binding.ts";
import { styleBundleValidator } from "./native-style-bundle.ts";
import { sealedExecutableFactory } from "./native-sealed-executable.ts";
import type { NativeBinding, NativeSessionOptions } from "./native-session-types.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import {
  assertNativeSessionValue,
  bindingCandidate,
  isFunction,
  nativeCount,
  nativeOptionalSessionMethods,
  nativeRequiredSessionMethods,
} from "./native-session-adapter.ts";
import type { NativeSessionDiagnostics, NativeSessionHandle } from "./native-public-types.ts";
export type {
  NativeBinding,
  NativeSealedExecutable,
  NativeSessionOptions,
} from "./native-session-types.ts";
export type {
  NativeAnsiSpan,
  NativeAppliedCommit,
  NativeAuthoritySnapshot,
  NativeCapabilityEvidence,
  NativeCapabilityRecognition,
  NativeCapabilitySnapshot,
  NativeCapabilitySource,
  NativeCapabilityState,
  NativeColorDepth,
  NativeCommitAcknowledgement,
  NativeCommitSubmission,
  NativeInputAdmission,
  NativeInputDrain,
  NativeInputFeedAcknowledgement,
  NativeInputDeadlineMetadata,
  NativeInputRecord,
  NativeInputTarget,
  NativeHitTestReceipt,
  NativeLoaderOptions,
  NativeOutputChunk,
  NativeOutputProfile,
  NativeOutputProfileKind,
  NativeOverlay,
  NativeResizeAcknowledgement,
  NativeSemanticEvent,
  NativeSessionDiagnostics,
  NativeSessionHandle,
  NativeTerminalObservation,
  NativeTargetBinding,
  NativeTerminalModes,
  NativeTextSelection,
  NativeTextSelectionPoint,
} from "./native-public-types.ts";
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

export type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeGeometryRect,
  NativeGeometryScroll,
  NativeGeometrySize,
  NativeGeometryTarget,
  NativeGeometryWitness,
  NativeInteractionGeometry,
} from "./native-geometry.ts";
export type { NativeCommitContext } from "./native-context.ts";
export type {
  NativeFrameCell,
  NativeFrameCursor,
  NativeFrameSnapshot,
  NativeFrameSpan,
} from "./native-frame.ts";
export type {
  NativeArtifactCell,
  NativeArtifactDescriptor,
  NativeArtifactManifest,
  NativeBuildConfiguration,
  NativeLibc,
  NativePlatformSelection,
  NativeRuntime,
} from "./native-artifact.ts";
export type { NativeArtifactIdentity } from "./native-artifact-identity.ts";
export { NATIVE_BUILD_CONFIGURATION } from "./native-artifact.ts";
export {
  createNativeSession,
  loadNativeBinding,
  nativeArtifactUrl,
  resolveNativeArtifactPath,
} from "./native-loader.ts";

export type NativeLoaderErrorCode =
  | "SYTUI_NATIVE_ARTIFACT_INVALID"
  | "SYTUI_NATIVE_ARTIFACT_MISSING"
  | "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED"
  | "SYTUI_NATIVE_PLATFORM_UNSUPPORTED"
  | "SYTUI_NATIVE_API_UNSUPPORTED"
  | "SYTUI_NATIVE_LOAD_FAILED";

export class NativeLoaderError extends Error {
  readonly code: NativeLoaderErrorCode;
  readonly artifactPath: string | null;

  constructor(code: NativeLoaderErrorCode, message: string, artifactPath: string | null = null) {
    super(`${code}: ${message}`);
    this.name = "NativeLoaderError";
    this.code = code;
    this.artifactPath = artifactPath;
    markNativeLoaderError(this);
  }
}

function invalidNativeArtifact(message: string, artifactPath: string): NativeLoaderError {
  return new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message, artifactPath);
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

export function asNativeBinding(
  value: unknown,
  artifactPath: string,
  artifactIdentity?: NativeArtifactIdentity,
): NativeBinding {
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
  const nativeCustomPaintRegistryConstructor =
    candidate.NativeCustomPaintRegistry ?? candidate.CustomPaintRegistry;
  const nativeMotionAuthoringConstructor =
    candidate.NativeMotionAuthoring ?? candidate.MotionAuthoring;
  const nativeRetireEntry = candidate.retire_entry ?? candidate.retireEntry;
  let binding: NativeBinding | undefined;
  const receiverGuard: NativeSessionReceiverGuard = (receiver: unknown): void => {
    if (receiver !== binding) {
      throw new TypeError("native binding method called with an invalid receiver");
    }
  };
  const createdBinding: NativeBinding = {
    NativeSession: loadedNativeSession(nativeSessionConstructor, artifactPath, artifactIdentity),
    ...(typeof nativeCustomPaintRegistryConstructor === "function"
      ? {
          NativeCustomPaintRegistry: loadedNativeCustomPaintRegistry(
            nativeCustomPaintRegistryConstructor,
            artifactPath,
          ),
        }
      : {}),
    ...loadedNativeStyleRegistryBinding(
      candidate.NativeStyleRegistry ?? candidate.StyleRegistry,
      artifactPath,
    ),
    ...(typeof nativeMotionAuthoringConstructor === "function"
      ? {
          NativeMotionAuthoring: loadedNativeMotionAuthoring(
            nativeMotionAuthoringConstructor,
            artifactPath,
          ),
        }
      : {}),
    ...loadedNativeRetirementBinding(
      typeof nativeRetireEntry === "function" ? nativeRetireEntry : undefined,
      artifactPath,
    ),
    ...loadedNativeCleanupJournalBinding(
      typeof candidate.NativeCleanupJournalTransaction === "function"
        ? candidate.NativeCleanupJournalTransaction
        : undefined,
      artifactPath,
    ),
    create(this: unknown, options?: NativeSessionOptions): NativeSessionHandle {
      receiverGuard(this);
      return nativeSessionHandle(
        create.call(null, options),
        artifactPath,
        artifactIdentity,
        options?.headless,
      );
    },
    ...styleBundleValidator(candidate, artifactPath, receiverGuard, invalidNativeArtifact),
    ...sealedExecutableFactory(candidate, artifactPath, receiverGuard, invalidNativeArtifact),
  };
  binding = freezeNativeArtifactValue(createdBinding, artifactIdentity, receiverGuard);
  return binding;
}
