import type { NativeInteractionGeometry } from "./native-geometry.ts";
import type { NativeFrameSnapshot } from "./native-frame.ts";
import { nativeAppliedCommit, nativeCommitAcknowledgement } from "./native-commit.ts";
import type { NativeSelectionOptions } from "./native-artifact.ts";
import type { UnicodeProfileId } from "@sytui/core";
import { registerCustomSurfaceNativeSession } from "@sytui/core/_private/custom-surface";
import { nativeInputDrain, nativeInputFeedAcknowledgement } from "./native-input.ts";
import { bindNativeCustomSurfaceSession } from "./native-custom-surface-private.ts";
import {
  nativeOptionalWaitForCommit,
  type NativeRequiredSessionMethods,
  type NativeSessionReceiverGuard,
} from "./native-loaded-session.ts";
import { nativeCustomSurfaceSessionAdapter } from "./native-custom-surface-session.ts";
import { nativeOptionalOutputMethods } from "./native-output-session.ts";
import { nativeResizeAcknowledgement, nativeSemanticEvents } from "./native-session-witness.ts";
import {
  nativeOptionalFailedCommitRecovery,
  nativeOptionalFailedCommitTransaction,
  nativeOptionalOutputRecoveryTransaction,
} from "./native-recovery.ts";
import { markNativeLoaderError } from "./native-loader-error.ts";
import {
  freezeNativeArtifactValue,
  type NativeArtifactIdentity,
} from "./native-artifact-identity.ts";
import { isNativeUint8Array } from "./native-safe.ts";
import { loadedNativeSession } from "./native-binding.ts";
import type {
  NativeBindingCandidate,
  NativeOptionalSessionMethods,
  NativeSessionConstructor,
  NativeSessionValue,
} from "./native-session-types.ts";
import type {
  InputCompositionPhase,
  InputParserEvent,
  InputParserSignal,
} from "./input-parser-types.ts";

const LOADED_NATIVE_SESSION_IDENTITIES = new WeakSet<object>();

/** Return true only for handles created by this loaded native adapter. */
export const isLoadedNativeSession = (value: unknown): value is NativeSessionHandle =>
  typeof value === "object" && value !== null && LOADED_NATIVE_SESSION_IDENTITIES.has(value);

export function registerLoadedNativeSession(value: object): void {
  LOADED_NATIVE_SESSION_IDENTITIES.add(value);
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

export interface NativeLoaderOptions extends NativeSelectionOptions {
  readonly artifactPath?: string | URL;
  /** Use a mode-free boundary when another host owns process stdio. */
  readonly headless?: boolean;
}

export interface NativeSessionOptions {
  readonly headless?: boolean;
}

export interface NativeCommitAcknowledgement {
  readonly accepted: boolean;
  readonly transaction: string;
  readonly queued: number;
  readonly woke: boolean;
}

/** Native ANSI color depth negotiated by the owning terminal host. */
export type NativeColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";

/** Output profile selected by the owning terminal host. */
export type NativeOutputProfileKind = "plain" | "ansi" | "terminfo";

export type NativeOutputProfile =
  | Readonly<{ readonly kind: "plain" }>
  | Readonly<{
      readonly kind: "ansi";
      readonly colorDepth?: NativeColorDepth;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
    }>
  | Readonly<{
      readonly kind: "terminfo";
      readonly name: string;
      readonly colorDepth?: NativeColorDepth;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
    }>;

/** Route-scoped capability evidence carried into native frame encoding. */
export type NativeCapabilityState = "disabled" | "observed" | "unknown" | "unsupported";
export type NativeCapabilitySource =
  | "configuration"
  | "environment"
  | "probe"
  | "route-observation"
  | "user";
export type NativeCapabilityRecognition = "confirmed" | "unknown";

export interface NativeCapabilityEvidence {
  readonly feature: string;
  readonly state: NativeCapabilityState;
  readonly source: NativeCapabilitySource;
  readonly routeGeneration: string;
  readonly recognition: NativeCapabilityRecognition;
  readonly conflict: boolean;
}

export interface NativeCapabilitySnapshot {
  readonly routeGeneration: string;
  readonly evidence: readonly NativeCapabilityEvidence[];
}

/** Mode evidence selected by the owning terminal host. */
export interface NativeTerminalModes {
  readonly alternateScreen: boolean;
  readonly bracketedPaste: boolean;
  readonly cursor: boolean;
  readonly mouse: boolean;
}

/** One native display-text range in an applied ANSI frame. */
export interface NativeAnsiSpan {
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly start: number;
  readonly end: number;
}

/** Public scene metadata carried with an admitted native mutation. */
export interface NativeCommitContext {
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
  /** Public frame identity carried into the native applied witness. */
  readonly frame?: string;
  readonly targetBindings?: readonly NativeTargetBinding[];
  /** Explicit native overlay placements admitted with this frame. */
  readonly overlays?: readonly NativeOverlay[];
  /** Color depth selected by the owning host for this native frame. */
  readonly colorDepth?: NativeColorDepth;
  /** Suppress foreground and background colors for this native frame. */
  readonly noColor?: boolean;
  /** Output profile selected by the owning host for this native frame. */
  readonly profile?: NativeOutputProfile;
  /** Unicode width and segmentation profile selected for this native frame. */
  readonly unicodeProfile?: UnicodeProfileId;
  /** Route-scoped capability evidence selected by the owning host. */
  readonly capabilitySnapshot?: NativeCapabilitySnapshot;
  /** Terminal mode evidence selected by the owning host. */
  readonly modes?: NativeTerminalModes;
  /** Require a complete repaint after uncertain native output progress. */
  readonly fullFrame?: boolean;
  /** Transaction whose uncertain output this full-frame commit recovers. */
  readonly recoveryOfTransaction?: string;
}

/** A mutation submission with the witness used to produce its frame. */
export interface NativeCommitSubmission {
  readonly bytes: Uint8Array;
  readonly context?: NativeCommitContext;
}

/** Binds one public scene node to its native retained-node handle. */
export interface NativeTargetBinding {
  readonly publicNode: string;
  readonly nativeNode: string;
  readonly generation: string;
}

/** A bounded overlay placement solved by the native layout engine. */
export interface NativeOverlay {
  readonly id: string;
  readonly owner: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zIndex: number;
  readonly clipToOwner: boolean;
  /** Explicit stacking evidence identifying a passive backdrop. */
  readonly backdrop?: boolean;
}
/** Witness emitted only after a native frame was applied and output admitted. */
export interface NativeAppliedCommit {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
  /** Logical frame identity from the commit context, not a host chunk counter. */
  readonly frame?: string;
  readonly geometry?: NativeInteractionGeometry;
  /** Content-bound visual evidence captured by the native frame pipeline. */
  readonly nativeFrame?: NativeFrameSnapshot;
  /** Native display-text ranges, excluding terminal control bytes. */
  readonly ansiSpans?: readonly NativeAnsiSpan[];
}

/** One bounded byte range from a commit-framed native output record. */
export interface NativeOutputChunk {
  readonly bytes: Uint8Array;
  readonly transaction: string;
  readonly frame: string;
  readonly rootEpoch: string;
  readonly offset: number;
  readonly total: number;
}

/** Admission provenance for one native semantic input event. */
export interface NativeInputAdmission {
  readonly sequence: string;
  /** Native-issued identifier for the physical feed that produced this event. */
  readonly admissionId?: string;
  readonly transaction: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

/** Native acknowledgement for one physical input feed. */
export interface NativeInputFeedAcknowledgement {
  /** Number of decoded native parser records admitted by this feed. */
  readonly count: number;
  readonly admissionId: string | null;
}

export interface NativeInputDrain {
  readonly bytes: Uint8Array;
  readonly admissions: readonly NativeInputAdmission[];
  /** Lossless parser records emitted by current native bindings. */
  readonly events?: readonly NativeInputRecord[];
}

export interface NativeInputTarget {
  readonly session: string;
  readonly node: string;
  readonly generation: string;
}

/** One lossless native parser record plus its native identity witness. */
export interface NativeInputRecord {
  readonly sequence: string;
  readonly routeGeneration: string;
  readonly event: InputParserEvent;
  readonly target: NativeInputTarget | null;
}

export interface NativeSemanticEvent {
  readonly kind: "commit";
  readonly transaction: string;
  readonly nodeCount: number;
  readonly applied?: NativeAppliedCommit;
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
  /** Verified identity of the artifact that created this session. */
  readonly artifactIdentity?: NativeArtifactIdentity;
  dispose(): void;
  close(): void;
  isDisposed(): boolean;
  commit(bytes: Uint8Array): NativeCommitAcknowledgement;
  readonly commitWithContext?: (
    bytes: Uint8Array,
    context: NativeCommitContext,
  ) => NativeCommitAcknowledgement;
  drainEvents(maximum: number): readonly NativeSemanticEvent[];
  pendingEvents(): number;
  /** Number of completed commit records available without waiting on the worker. */
  readonly pendingReadyEvents?: () => number;
  /** One-shot transaction witness for the most recently drained commit failure. */
  readonly failedCommitTransaction?: () => string | null;
  /** Whether the most recently drained commit failure needs a full frame. */
  readonly failedCommitRequiresRecovery?: () => boolean;
  /** Live transaction barrier while native output awaits a full-frame recovery. */
  readonly outputRecoveryTransaction?: () => string | null;
  /** Wait for one exact commit completion at the synchronous compatibility boundary. */
  readonly waitForCommit?: (transaction: string) => boolean;
  feedInput(bytes: Uint8Array): number;
  readonly feedInputWithAdmission?: (bytes: Uint8Array) => NativeInputFeedAcknowledgement;
  /** Admit a native EOF record without handing bytes to a second parser. */
  readonly eof?: () => NativeInputFeedAcknowledgement;
  /** Admit a normalized native process signal. */
  readonly signal?: (signal: InputParserSignal) => NativeInputFeedAcknowledgement;
  /** Admit a native IME composition phase. */
  readonly composition?: (
    phase: InputCompositionPhase,
    preedit: string,
    cursor: number,
  ) => NativeInputFeedAcknowledgement;
  drainInputEvents(maximum: number): Uint8Array;
  readonly drainInputEventsWithProvenance?: (maximum: number) => NativeInputDrain;
  pendingInputEvents(): number;
  /** Number of completed input records available without waiting on the worker. */
  readonly pendingReadyInputEvents?: () => number;
  resize(columns: number, rows: number): NativeResizeAcknowledgement;
  drainOutput(maximum: number): Uint8Array;
  /** Read the next output record witness without consuming bytes. */
  readonly peekOutputWithProvenance?: () => NativeOutputChunk | null;
  /** Drain bytes only from the next commit-framed output record. */
  readonly drainOutputWithProvenance?: (maximum: number) => NativeOutputChunk | null;
  pendingOutput(): number;
  lastFrameRevision(): string | null;
  readonly lastAppliedCommit?: () => NativeAppliedCommit | null;
  diagnostics(): NativeSessionDiagnostics;
  setWakeHandler(handler: (() => void) | null): void;
  wakeCount(): number;
}

export interface NativeBinding {
  /** Verified identity of the artifact that backs this binding. */
  readonly artifactIdentity?: NativeArtifactIdentity;
  readonly NativeSession: new () => NativeSessionHandle;
  readonly create: (options?: NativeSessionOptions) => NativeSessionHandle;
}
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function invalidNativeArtifact(message: string, artifactPath: string): NativeLoaderError {
  return new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message, artifactPath);
}

function nativeCustomSurfaceDisposedError(): NativeLoaderError {
  return new NativeLoaderError(
    "SYTUI_NATIVE_API_UNSUPPORTED",
    "the native session is already disposed",
  );
}

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function nativeBytes(value: unknown, operation: string, artifactPath: string): Uint8Array {
  if (!isNativeUint8Array(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `the artifact returned a non-byte result for ${operation}`,
      artifactPath,
    );
  }
  return new Uint8Array(value);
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

function nativeCount(value: unknown, operation: string, artifactPath: string): number {
  if (!isSafeCount(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `the artifact returned an invalid ${operation}`,
      artifactPath,
    );
  }
  return value;
}

function nativeRevision(value: unknown, artifactPath: string): string | null {
  if (value !== null && typeof value !== "string") {
    throw invalidNativeArtifact(
      "the artifact returned an invalid last frame revision",
      artifactPath,
    );
  }
  return value;
}

function nativeOptionalInputMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
): NativeOptionalSessionMethods {
  const commitWithContext = value.commit_with_context ?? value.commitWithContext;
  const drainInputEventsWithProvenance =
    value.drain_input_events_with_provenance ?? value.drainInputEventsWithProvenance;
  const feedInputWithAdmission = value.feed_input_with_admission ?? value.feedInputWithAdmission;
  const eof = value.eof;
  const signal = value.signal;
  const composition = value.composition;
  return {
    ...(isFunction(commitWithContext)
      ? {
          commitWithContext: guardedNativeMethod<
            [Uint8Array, NativeCommitContext],
            NativeCommitAcknowledgement
          >(receiverGuard, (bytes, context) =>
            nativeCommitAcknowledgement(
              commitWithContext.call(
                value,
                bytes,
                context.sessionGeneration,
                context.sceneRevision,
                context.rootEpoch,
                context.columns,
                context.rows,
                context.targetBindings,
                context.frame,
                context.overlays,
                context.colorDepth,
                context.noColor,
                context.profile,
                context.unicodeProfile,
                context.capabilitySnapshot,
                context.modes,
                context.fullFrame,
                context.recoveryOfTransaction,
              ),
              artifactPath,
              invalidNativeArtifact,
            ),
          ),
        }
      : {}),
    ...(isFunction(drainInputEventsWithProvenance)
      ? {
          drainInputEventsWithProvenance: guardedNativeMethod<[number], NativeInputDrain>(
            receiverGuard,
            (maximum) =>
              nativeInputDrain(
                drainInputEventsWithProvenance.call(value, maximum),
                artifactPath,
                invalidNativeArtifact,
              ),
          ),
        }
      : {}),
    ...(isFunction(feedInputWithAdmission)
      ? {
          feedInputWithAdmission: guardedNativeMethod<[Uint8Array], NativeInputFeedAcknowledgement>(
            receiverGuard,
            (bytes) =>
              nativeInputFeedAcknowledgement(
                feedInputWithAdmission.call(value, bytes),
                artifactPath,
                invalidNativeArtifact,
              ),
          ),
        }
      : {}),
    ...(isFunction(eof)
      ? {
          eof: guardedNativeMethod<[], NativeInputFeedAcknowledgement>(receiverGuard, () =>
            nativeInputFeedAcknowledgement(eof.call(value), artifactPath, invalidNativeArtifact),
          ),
        }
      : {}),
    ...(isFunction(signal)
      ? {
          signal: guardedNativeMethod<[InputParserSignal], NativeInputFeedAcknowledgement>(
            receiverGuard,
            (signalName) =>
              nativeInputFeedAcknowledgement(
                signal.call(value, signalName),
                artifactPath,
                invalidNativeArtifact,
              ),
          ),
        }
      : {}),
    ...(isFunction(composition)
      ? {
          composition: guardedNativeMethod<
            [InputCompositionPhase, string, number],
            NativeInputFeedAcknowledgement
          >(receiverGuard, (phase, preedit, cursor) =>
            nativeInputFeedAcknowledgement(
              composition.call(value, phase, preedit, cursor),
              artifactPath,
              invalidNativeArtifact,
            ),
          ),
        }
      : {}),
  };
}

function nativeOptionalSessionMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
): NativeOptionalSessionMethods {
  const lastAppliedCommit = value.last_applied_commit ?? value.lastAppliedCommit;
  const pendingReadyEvents = value.pending_ready_events ?? value.pendingReadyEvents;
  const pendingReadyInputEvents = value.pending_ready_input_events ?? value.pendingReadyInputEvents;
  return {
    ...nativeOptionalFailedCommitMethods(value, artifactPath, receiverGuard),
    ...nativeOptionalOutputRecoveryTransaction(
      value,
      artifactPath,
      invalidNativeArtifact,
      receiverGuard,
    ),
    ...(isFunction(pendingReadyEvents)
      ? {
          pendingReadyEvents: guardedNativeMethod<[], number>(receiverGuard, () =>
            nativeCount(pendingReadyEvents.call(value), "ready event count", artifactPath),
          ),
        }
      : {}),
    ...(isFunction(pendingReadyInputEvents)
      ? {
          pendingReadyInputEvents: guardedNativeMethod<[], number>(receiverGuard, () =>
            nativeCount(pendingReadyInputEvents.call(value), "ready input count", artifactPath),
          ),
        }
      : {}),
    ...nativeOptionalInputMethods(value, artifactPath, receiverGuard),
    ...nativeOptionalWaitForCommit(value, artifactPath, invalidNativeArtifact, receiverGuard),
    ...nativeOptionalAppliedCommit(lastAppliedCommit, value, artifactPath, receiverGuard),
    ...nativeOptionalOutputMethods(value, artifactPath, invalidNativeArtifact, receiverGuard),
  };
}

function nativeOptionalFailedCommitMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
): Pick<NativeSessionHandle, "failedCommitTransaction" | "failedCommitRequiresRecovery"> {
  const failedCommitTransaction = nativeOptionalFailedCommitTransaction(
    value,
    artifactPath,
    invalidNativeArtifact,
  ).failedCommitTransaction;
  const failedCommitRequiresRecovery = nativeOptionalFailedCommitRecovery(
    value,
    artifactPath,
    invalidNativeArtifact,
  ).failedCommitRequiresRecovery;
  return {
    ...(failedCommitTransaction === undefined
      ? {}
      : {
          failedCommitTransaction: guardedNativeMethod<[], string | null>(receiverGuard, () =>
            failedCommitTransaction(),
          ),
        }),
    ...(failedCommitRequiresRecovery === undefined
      ? {}
      : {
          failedCommitRequiresRecovery: guardedNativeMethod<[], boolean>(receiverGuard, () =>
            failedCommitRequiresRecovery(),
          ),
        }),
  };
}

function nativeSurfaceAdapter(
  value: NativeSessionValue,
  artifactPath: string,
  isDisposed: () => boolean,
) {
  const sessionIdentity = Object.freeze({});
  const adapter = nativeCustomSurfaceSessionAdapter(
    value.render_custom_surface ?? value.renderCustomSurface,
    value,
    artifactPath,
    sessionIdentity,
    isDisposed,
    invalidNativeArtifact,
    nativeCustomSurfaceDisposedError,
  );
  registerCustomSurfaceNativeSession(sessionIdentity);
  return adapter;
}
function nativeOptionalAppliedCommit(
  value: unknown,
  session: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
): Pick<NativeSessionHandle, "lastAppliedCommit"> {
  if (!isFunction(value)) return {};
  return {
    lastAppliedCommit(this: unknown): NativeAppliedCommit | null {
      receiverGuard(this);
      return nativeAppliedCommit(value.call(session), artifactPath, invalidNativeArtifact);
    },
  };
}

interface NativeSessionState {
  disposed: boolean;
  wakeHandler: (() => void) | null;
}

function guardedNativeMethod<Arguments extends readonly unknown[], Result>(
  receiverGuard: NativeSessionReceiverGuard,
  operation: (...args: Arguments) => Result,
): (this: unknown, ...args: Arguments) => Result {
  return function (this: unknown, ...args: Arguments): Result {
    receiverGuard(this);
    return operation(...args);
  };
}

function nativeRequiredSessionMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  state: NativeSessionState,
): NativeRequiredSessionMethods {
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
  return {
    dispose: guardedNativeMethod<[], void>(receiverGuard, () => {
      dispose.call(value);
      state.disposed = true;
    }),
    close: guardedNativeMethod<[], void>(receiverGuard, () => {
      dispose.call(value);
      state.disposed = true;
    }),
    isDisposed: guardedNativeMethod<[], boolean>(receiverGuard, () => {
      const result: unknown = isDisposed.call(value);
      if (typeof result !== "boolean") {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned a non-boolean disposal state",
          artifactPath,
        );
      }
      return result;
    }),
    commit: guardedNativeMethod<[Uint8Array], NativeCommitAcknowledgement>(receiverGuard, (bytes) =>
      nativeCommitAcknowledgement(commit.call(value, bytes), artifactPath, invalidNativeArtifact),
    ),
    drainEvents: guardedNativeMethod<[number], readonly NativeSemanticEvent[]>(
      receiverGuard,
      (maximum) =>
        nativeSemanticEvents(drainEvents.call(value, maximum), artifactPath, invalidNativeArtifact),
    ),
    pendingEvents: guardedNativeMethod<[], number>(receiverGuard, () =>
      nativeCount(pendingEvents.call(value), "pending event count", artifactPath),
    ),
    feedInput: guardedNativeMethod<[Uint8Array], number>(receiverGuard, (bytes) => {
      const result: unknown = feedInput.call(value, bytes);
      if (!isSafeCount(result)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the artifact returned an invalid admitted input count",
          artifactPath,
        );
      }
      return result;
    }),
    drainInputEvents: guardedNativeMethod<[number], Uint8Array>(receiverGuard, (maximum) =>
      nativeBytes(drainInputEvents.call(value, maximum), "input event drain", artifactPath),
    ),
    pendingInputEvents: guardedNativeMethod<[], number>(receiverGuard, () =>
      nativeCount(pendingInputEvents.call(value), "pending input count", artifactPath),
    ),
    resize: guardedNativeMethod<[number, number], NativeResizeAcknowledgement>(
      receiverGuard,
      (columns, rows) =>
        nativeResizeAcknowledgement(
          resize.call(value, columns, rows),
          artifactPath,
          invalidNativeArtifact,
        ),
    ),
    drainOutput: guardedNativeMethod<[number], Uint8Array>(receiverGuard, (maximum) =>
      nativeBytes(drainOutput.call(value, maximum), "terminal output drain", artifactPath),
    ),
    pendingOutput: guardedNativeMethod<[], number>(receiverGuard, () =>
      nativeCount(pendingOutput.call(value), "pending output count", artifactPath),
    ),
    lastFrameRevision: guardedNativeMethod<[], string | null>(receiverGuard, () =>
      nativeRevision(lastFrameRevision.call(value), artifactPath),
    ),
  };
}

export function nativeSessionHandle(
  value: unknown,
  artifactPath: string,
  artifactIdentity?: NativeArtifactIdentity,
): NativeSessionHandle {
  assertNativeSessionValue(value, artifactPath);
  const setWakeHandler = value.setWakeHandler;
  const wakeCount = value.wakeCount;
  const state: NativeSessionState = { disposed: false, wakeHandler: null };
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
    ...nativeOptionalSessionMethods(value, artifactPath, receiverGuard),
    ...nativeRequiredSessionMethods(value, artifactPath, receiverGuard, state),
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
      setWakeHandler.call(value, handler === null ? null : guardedWakeHandler);
      state.wakeHandler = handler;
    },
    wakeCount(this: unknown): number {
      receiverGuard(this);
      return nativeCount(wakeCount.call(value), "wake count", artifactPath);
    },
  };
  handle = createdHandle;
  const customSurfaceAdapter = nativeSurfaceAdapter(value, artifactPath, () => state.disposed);
  if (customSurfaceAdapter !== undefined) {
    bindNativeCustomSurfaceSession(createdHandle, customSurfaceAdapter);
  }
  LOADED_NATIVE_SESSION_IDENTITIES.add(createdHandle);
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
  let binding: NativeBinding | undefined;
  const receiverGuard: NativeSessionReceiverGuard = (receiver: unknown): void => {
    if (receiver !== binding) {
      throw new TypeError("native binding method called with an invalid receiver");
    }
  };
  const createdBinding: NativeBinding = {
    NativeSession: loadedNativeSession(nativeSessionConstructor, artifactPath, artifactIdentity),
    create(this: unknown, options?: NativeSessionOptions): NativeSessionHandle {
      receiverGuard(this);
      return nativeSessionHandle(create.call(null, options), artifactPath, artifactIdentity);
    },
  };
  binding = freezeNativeArtifactValue(createdBinding, artifactIdentity, receiverGuard);
  return binding;
}
