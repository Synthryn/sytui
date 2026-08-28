import { parseNativeGeometry, type NativeInteractionGeometry } from "./native-geometry.ts";
import { nativeFrameSnapshot, type NativeFrameSnapshot } from "./native-frame.ts";
import type { NativeSelectionOptions } from "./native-artifact.ts";
import { nativeInputDrain, nativeInputFeedAcknowledgement } from "./native-input.ts";
import {
  bindNativeSessionIdentity,
  issueNativeCustomSurfaceReceipt,
  nativeCustomSurfaceRequestFingerprint,
  takeNativeCustomSurfaceReceipt,
} from "./native-custom-surface-receipt.ts";
import {
  nativeOptionalWaitForCommit,
  type NativeRequiredSessionMethods,
  type NativeSessionReceiverGuard,
} from "./native-loaded-session.ts";
import { nativeOptionalOutputMethods } from "./native-output-session.ts";
import { markNativeLoaderError } from "./native-loader-error.ts";
import {
  freezeNativeArtifactValue,
  type NativeArtifactIdentity,
} from "./native-artifact-identity.ts";
import { loadedNativeSession } from "./native-binding.ts";
import type {
  InputCompositionPhase,
  InputParserEvent,
  InputParserSignal,
} from "./input-parser-types.ts";

export interface NativeCustomSurfacePoint {
  readonly column: number;
  readonly row: number;
}

export interface NativeCustomSurfaceRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeCustomSurfaceStyle {
  readonly foreground?: string;
  readonly background?: string;
  readonly attributes: readonly string[];
}

export interface NativeCustomSurfaceCell {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly style?: NativeCustomSurfaceStyle;
  readonly semantic_owner?: string;
  readonly hit_owner?: string | null;
}

export interface NativeCustomSurfaceRun {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly wrap: boolean;
  readonly style?: NativeCustomSurfaceStyle;
  readonly semantic_owner?: string;
  readonly hit_owner?: string | null;
}

export interface NativeCustomSurfaceLimits {
  readonly max_cells: number;
  readonly max_output_spans: number;
  readonly max_runs: number;
  readonly max_text_bytes: number;
  readonly max_text_units: number;
}

export interface NativeCustomSurfaceRenderRequest {
  readonly columns: number;
  readonly rows: number;
  readonly clip: NativeCustomSurfaceRect;
  readonly origin: NativeCustomSurfacePoint;
  readonly profile: string;
  readonly cells: readonly NativeCustomSurfaceCell[];
  readonly runs: readonly NativeCustomSurfaceRun[];
  readonly limits: NativeCustomSurfaceLimits;
}

/** An opaque receipt retained by the host after a native custom-surface call. */
export interface NativeCustomSurfaceReceipt {
  readonly kind: "native-custom-surface-receipt";
}

export function consumeNativeCustomSurfaceReceipt(
  receipt: NativeCustomSurfaceReceipt,
  request: NativeCustomSurfaceRenderRequest,
  session: Pick<NativeSessionHandle, "isDisposed">,
): unknown {
  if (session.isDisposed()) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the native session is already disposed",
    );
  }
  return takeNativeCustomSurfaceReceipt(
    receipt,
    request,
    session,
    (message) => new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message),
  );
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
  /** Render a semantic custom-surface request in the native Unicode engine. */
  readonly renderCustomSurface?: (
    request: NativeCustomSurfaceRenderRequest,
  ) => NativeCustomSurfaceReceipt;
  drainEvents(maximum: number): readonly NativeSemanticEvent[];
  pendingEvents(): number;
  /** Number of completed commit records available without waiting on the worker. */
  readonly pendingReadyEvents?: () => number;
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

function nativeDataProperty(
  value: Readonly<Record<string, unknown>>,
  key: string,
  artifactPath: string,
): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) {
    throw invalidNativeArtifact(
      `the artifact returned an accessor custom surface field (${key})`,
      artifactPath,
    );
  }
  return descriptor.value;
}

function nativeCustomSurfaceOutputValue(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
): unknown {
  const cells = nativeDataProperty(value, "cells", artifactPath);
  const runs = nativeDataProperty(value, "runs", artifactPath);
  const clipped = nativeDataProperty(value, "clipped", artifactPath);
  const malformedTextClusters =
    nativeDataProperty(value, "malformedTextClusters", artifactPath) ??
    nativeDataProperty(value, "malformed_text_clusters", artifactPath);
  const frameHash =
    nativeDataProperty(value, "frameHash", artifactPath) ??
    nativeDataProperty(value, "frame_hash", artifactPath);
  const spans = nativeDataProperty(value, "spans", artifactPath);
  const profile = nativeDataProperty(value, "profile", artifactPath);
  const columns = nativeDataProperty(value, "columns", artifactPath);
  const rows = nativeDataProperty(value, "rows", artifactPath);
  const evidence = {
    authority: "native" as const,
    ...(columns === undefined ? {} : { columns }),
    ...(frameHash === undefined ? {} : { frameHash }),
    ...(profile === undefined ? {} : { profile }),
    ...(rows === undefined ? {} : { rows }),
    ...(spans === undefined ? {} : { spans }),
  };
  return {
    ...(cells === undefined ? {} : { cells }),
    ...(clipped === undefined ? {} : { clipped }),
    ...(malformedTextClusters === undefined ? {} : { malformedTextClusters }),
    evidence,
    ...(runs === undefined ? {} : { runs }),
  };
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
  readonly commit_with_context?: (...args: readonly unknown[]) => unknown;
  readonly commitWithContext?: (...args: readonly unknown[]) => unknown;
  readonly render_custom_surface?: (...args: readonly unknown[]) => unknown;
  readonly renderCustomSurface?: (...args: readonly unknown[]) => unknown;
  readonly drainEvents: (...args: readonly unknown[]) => unknown;
  readonly pendingEvents: (...args: readonly unknown[]) => unknown;
  readonly pending_ready_events?: (...args: readonly unknown[]) => unknown;
  readonly pendingReadyEvents?: (...args: readonly unknown[]) => unknown;
  readonly feedInput: (...args: readonly unknown[]) => unknown;
  readonly feed_input_with_admission?: (...args: readonly unknown[]) => unknown;
  readonly feedInputWithAdmission?: (...args: readonly unknown[]) => unknown;
  readonly eof?: (...args: readonly unknown[]) => unknown;
  readonly signal?: (...args: readonly unknown[]) => unknown;
  readonly composition?: (...args: readonly unknown[]) => unknown;
  readonly drainInputEvents: (...args: readonly unknown[]) => unknown;
  readonly drain_input_events_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly drainInputEventsWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly pendingInputEvents: (...args: readonly unknown[]) => unknown;
  readonly pending_ready_input_events?: (...args: readonly unknown[]) => unknown;
  readonly pendingReadyInputEvents?: (...args: readonly unknown[]) => unknown;
  readonly resize: (...args: readonly unknown[]) => unknown;
  readonly drainOutput: (...args: readonly unknown[]) => unknown;
  readonly last_applied_commit?: (...args: readonly unknown[]) => unknown;
  readonly lastAppliedCommit?: (...args: readonly unknown[]) => unknown;
  readonly peek_output_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly peekOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly drain_output_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly drainOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly pendingOutput: (...args: readonly unknown[]) => unknown;
  readonly lastFrameRevision: (...args: readonly unknown[]) => unknown;
  readonly setWakeHandler: (...args: readonly unknown[]) => unknown;
  readonly wakeCount: (...args: readonly unknown[]) => unknown;
}

function isNativeBindingCandidate(
  value: Readonly<Record<string, unknown>>,
): value is NativeBindingCandidate {
  return isFunction(value.create) && isFunction(value.NativeSession);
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

function nativeCommitAcknowledgement(
  value: unknown,
  artifactPath: string,
): NativeCommitAcknowledgement {
  if (!isRecord(value) || typeof value.accepted !== "boolean") {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid commit acknowledgement",
      artifactPath,
    );
  }
  const { transaction, queued, woke } = value;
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
  return Object.freeze({ accepted: value.accepted, transaction, queued, woke });
}

function nativeAppliedCommit(value: unknown, artifactPath: string): NativeAppliedCommit | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw invalidNativeArtifact(
      "the artifact returned an invalid applied commit witness",
      artifactPath,
    );
  }
  const transaction = value.transaction;
  const sessionGeneration = value.session_generation ?? value.sessionGeneration;
  const sceneRevision = value.scene_revision ?? value.sceneRevision;
  const rootEpoch = value.root_epoch ?? value.rootEpoch;
  const columns = value.columns;
  const rows = value.rows;
  if (
    typeof transaction !== "string" ||
    typeof sessionGeneration !== "string" ||
    typeof sceneRevision !== "string" ||
    typeof rootEpoch !== "string" ||
    !isSafeCount(columns) ||
    !isSafeCount(rows) ||
    columns === 0 ||
    rows === 0
  ) {
    throw invalidNativeArtifact(
      "the artifact returned malformed applied commit witness fields",
      artifactPath,
    );
  }
  const geometry = parseNativeGeometry(value.geometry, artifactPath, (message, path) => {
    return new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message, path);
  });
  const nativeFrame = nativeFrameSnapshot(value.native_frame ?? value.nativeFrame, artifactPath);
  return Object.freeze({
    transaction,
    sessionGeneration,
    sceneRevision,
    rootEpoch,
    columns,
    rows,
    ...(typeof value.frame === "string" && value.frame.length > 0 ? { frame: value.frame } : {}),
    ...(geometry === null ? {} : { geometry }),
    ...(nativeFrame === null ? {} : { nativeFrame }),
  });
}

function nativeSemanticEvents(
  value: unknown,
  artifactPath: string,
): readonly NativeSemanticEvent[] {
  if (!Array.isArray(value)) {
    throw invalidNativeArtifact(
      "the artifact returned a non-array event drain result",
      artifactPath,
    );
  }
  return Object.freeze(
    value.map((event: unknown) => {
      const nodeCount = isRecord(event) ? (event.node_count ?? event.nodeCount) : undefined;
      if (
        !isRecord(event) ||
        event.kind !== "commit" ||
        typeof event.transaction !== "string" ||
        typeof nodeCount !== "number" ||
        !Number.isSafeInteger(nodeCount) ||
        nodeCount < 0
      ) {
        throw invalidNativeArtifact(
          "the artifact returned a malformed semantic event",
          artifactPath,
        );
      }
      const applied = nativeAppliedCommit(event.applied, artifactPath);
      return Object.freeze({
        kind: "commit" as const,
        transaction: event.transaction,
        nodeCount,
        ...(applied === null ? {} : { applied }),
      });
    }),
  );
}

function nativeResizeAcknowledgement(
  value: unknown,
  artifactPath: string,
): NativeResizeAcknowledgement {
  if (!isRecord(value)) {
    throw invalidNativeArtifact(
      "the artifact returned an invalid resize acknowledgement",
      artifactPath,
    );
  }
  const { columns, rows, sequence, woke } = value;
  if (
    !isSafeCount(columns) ||
    !isSafeCount(rows) ||
    columns === 0 ||
    rows === 0 ||
    typeof sequence !== "string" ||
    typeof woke !== "boolean"
  ) {
    throw invalidNativeArtifact(
      "the artifact returned malformed resize acknowledgement fields",
      artifactPath,
    );
  }
  return Object.freeze({ columns, rows, sequence, woke });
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

type NativeOptionalSessionMethods = Pick<
  NativeSessionHandle,
  | "renderCustomSurface"
  | "pendingReadyEvents"
  | "waitForCommit"
  | "pendingReadyInputEvents"
  | "commitWithContext"
  | "drainInputEventsWithProvenance"
  | "feedInputWithAdmission"
  | "eof"
  | "signal"
  | "composition"
  | "lastAppliedCommit"
  | "peekOutputWithProvenance"
  | "drainOutputWithProvenance"
>;

function nativeOptionalInputMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  sessionIdentity: object,
): NativeOptionalSessionMethods {
  const commitWithContext = value.commit_with_context ?? value.commitWithContext;
  const renderCustomSurface = value.render_custom_surface ?? value.renderCustomSurface;
  const drainInputEventsWithProvenance =
    value.drain_input_events_with_provenance ?? value.drainInputEventsWithProvenance;
  const feedInputWithAdmission = value.feed_input_with_admission ?? value.feedInputWithAdmission;
  const eof = value.eof;
  const signal = value.signal;
  const composition = value.composition;
  return {
    ...(isFunction(renderCustomSurface)
      ? {
          renderCustomSurface: guardedNativeMethod<
            [NativeCustomSurfaceRenderRequest],
            NativeCustomSurfaceReceipt
          >(receiverGuard, (request) => {
            const requestFingerprint = nativeCustomSurfaceRequestFingerprint(request);
            const output = renderCustomSurface.call(value, request);
            if (
              !isRecord(output) ||
              Array.isArray(output) ||
              (Reflect.getPrototypeOf(output) !== Object.prototype &&
                Reflect.getPrototypeOf(output) !== null)
            ) {
              throw invalidNativeArtifact(
                "the artifact returned an invalid custom surface receipt",
                artifactPath,
              );
            }
            return issueNativeCustomSurfaceReceipt(
              nativeCustomSurfaceOutputValue(output, artifactPath),
              requestFingerprint,
              sessionIdentity,
            );
          }),
        }
      : {}),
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
              ),
              artifactPath,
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
  sessionIdentity: object,
): NativeOptionalSessionMethods {
  const lastAppliedCommit = value.last_applied_commit ?? value.lastAppliedCommit;
  const pendingReadyEvents = value.pending_ready_events ?? value.pendingReadyEvents;
  const pendingReadyInputEvents = value.pending_ready_input_events ?? value.pendingReadyInputEvents;
  return {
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
    ...nativeOptionalInputMethods(value, artifactPath, receiverGuard, sessionIdentity),
    ...nativeOptionalWaitForCommit(value, artifactPath, invalidNativeArtifact, receiverGuard),
    ...nativeOptionalAppliedCommit(lastAppliedCommit, value, artifactPath, receiverGuard),
    ...nativeOptionalOutputMethods(value, artifactPath, invalidNativeArtifact, receiverGuard),
  };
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
      return nativeAppliedCommit(value.call(session), artifactPath);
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
      nativeCommitAcknowledgement(commit.call(value, bytes), artifactPath),
    ),
    drainEvents: guardedNativeMethod<[number], readonly NativeSemanticEvent[]>(
      receiverGuard,
      (maximum) => nativeSemanticEvents(drainEvents.call(value, maximum), artifactPath),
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
        nativeResizeAcknowledgement(resize.call(value, columns, rows), artifactPath),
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
  const sessionIdentity = Object.freeze({});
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
    ...nativeOptionalSessionMethods(value, artifactPath, receiverGuard, sessionIdentity),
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
  bindNativeSessionIdentity(createdHandle, sessionIdentity);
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
