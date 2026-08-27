import { parseNativeGeometry, type NativeInteractionGeometry } from "./native-geometry.ts";
import type { NativeSelectionOptions } from "./native-artifact.ts";
import { nativeInputDrain, nativeInputFeedAcknowledgement } from "./native-input.ts";
import { installNativeLoadedSessionMethods } from "./native-loaded-session.ts";
import { nativeOptionalOutputMethods } from "./native-output-session.ts";
import type {
  InputCompositionPhase,
  InputParserEvent,
  InputParserSignal,
} from "./input-parser-types.ts";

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
  NativeArtifactCell,
  NativeArtifactDescriptor,
  NativeArtifactManifest,
  NativeBuildConfiguration,
  NativeLibc,
  NativePlatformSelection,
  NativeRuntime,
} from "./native-artifact.ts";
export { NATIVE_BUILD_CONFIGURATION } from "./native-artifact.ts";
export {
  createNativeSession,
  loadNativeBinding,
  nativeArtifactUrl,
  resolveNativeArtifactPath,
} from "./native-loader.ts";

export type HostEngineKind = "native" | "typescript";

export interface HostEngineSelectionOptions {
  readonly engine?: HostEngineKind;
  readonly allowTypeScriptEngine?: boolean;
}

export interface NativeLoaderOptions extends NativeSelectionOptions {
  readonly artifactPath?: string | URL;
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

export interface NativeFrameSpan {
  readonly id: string;
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: string;
}

export interface NativeFrameCell {
  readonly kind: "empty" | "head" | "continuation";
  readonly spanId: string | null;
  readonly headOffset: number | null;
}

export interface NativeFrameCursor {
  readonly column: number;
  readonly row: number;
  readonly visible: boolean;
  readonly shape: "bar" | "block" | "underline";
}

/** Bounded screen/cell data captured after native composition and output admission. */
export interface NativeFrameSnapshot {
  readonly frameHash: string;
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly NativeFrameSpan[];
  readonly cells: readonly NativeFrameCell[];
  readonly cursor: NativeFrameCursor | null;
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
  readonly NativeSession: new () => NativeSessionHandle;
  readonly create: () => NativeSessionHandle;
}

export type NativeLoaderErrorCode =
  | "SYTUI_NATIVE_ARTIFACT_INVALID"
  | "SYTUI_NATIVE_ARTIFACT_MISSING"
  | "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED"
  | "SYTUI_NATIVE_PLATFORM_UNSUPPORTED"
  | "SYTUI_NATIVE_API_UNSUPPORTED"
  | "SYTUI_NATIVE_ENGINE_MIGRATION_ONLY"
  | "SYTUI_NATIVE_LOAD_FAILED";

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

function invalidNativeArtifact(message: string, artifactPath: string): NativeLoaderError {
  return new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message, artifactPath);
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
  readonly pendingOutput: (...args: readonly unknown[]) => unknown;
  readonly lastFrameRevision: (...args: readonly unknown[]) => unknown;
  readonly last_applied_commit?: (...args: readonly unknown[]) => unknown;
  readonly lastAppliedCommit?: (...args: readonly unknown[]) => unknown;
  readonly peek_output_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly peekOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly drain_output_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly drainOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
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

const MAX_NATIVE_FRAME_DIMENSION = 32_768;
const MAX_NATIVE_FRAME_CELLS = 1_000_000;
const MAX_NATIVE_FRAME_SPAN_TEXT = 1_000_000;
const MAX_NATIVE_UINT64 = (1n << 64n) - 1n;

function nativeFrameUint64(value: unknown, label: string, artifactPath: string): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} must be a canonical unsigned 64-bit integer`,
      artifactPath,
    );
  }
  const parsed = BigInt(value);
  if (parsed > MAX_NATIVE_UINT64) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is out of range`,
      artifactPath,
    );
  }
  return parsed.toString(10);
}

function nativeFrameDimension(value: unknown, label: string, artifactPath: string): number {
  if (!isSafeCount(value) || value < 1 || value > MAX_NATIVE_FRAME_DIMENSION) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is outside the native frame dimension limit`,
      artifactPath,
    );
  }
  return value;
}

function nativeFrameSnapshot(value: unknown, artifactPath: string): NativeFrameSnapshot | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid native frame snapshot",
      artifactPath,
    );
  }
  const frameHash = nativeFrameUint64(
    value.frame_hash ?? value.frameHash,
    "native frame hash",
    artifactPath,
  );
  const columns = nativeFrameDimension(value.columns, "native frame columns", artifactPath);
  const rows = nativeFrameDimension(value.rows, "native frame rows", artifactPath);
  const spansValue = value.spans;
  const cellsValue = value.cells;
  if (!Array.isArray(spansValue) || !Array.isArray(cellsValue)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned incomplete native frame tables",
      artifactPath,
    );
  }
  const cellCount = columns * rows;
  if (cellCount > MAX_NATIVE_FRAME_CELLS || cellsValue.length !== cellCount) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid native frame cell count",
      artifactPath,
    );
  }
  if (spansValue.length > MAX_NATIVE_FRAME_CELLS) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned too many native frame spans",
      artifactPath,
    );
  }
  const spanIds = new Set<string>();
  const spans = spansValue.map((entry: unknown, index: number) => {
    if (!isRecord(entry)) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame span ${index} is not an object`,
        artifactPath,
      );
    }
    const id = nativeFrameUint64(entry.id, `native frame span ${index} ID`, artifactPath);
    const row = nativeFrameCoordinate(
      entry.row,
      rows,
      `native frame span ${index} row`,
      artifactPath,
    );
    const column = nativeFrameCoordinate(
      entry.column,
      columns,
      `native frame span ${index} column`,
      artifactPath,
    );
    const width = entry.width;
    const text = entry.text;
    const styleId = nativeFrameUint64(
      entry.style_id ?? entry.styleId ?? "0",
      `native frame span ${index} style ID`,
      artifactPath,
    );
    if (
      !isSafeCount(width) ||
      width < 1 ||
      width > columns - column ||
      typeof text !== "string" ||
      text.length < 1 ||
      text.length > MAX_NATIVE_FRAME_SPAN_TEXT ||
      spanIds.has(id)
    ) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame span ${index} has invalid bounded text or identity`,
        artifactPath,
      );
    }
    spanIds.add(id);
    return Object.freeze({ id, row, column, width, text, styleId });
  });
  const cells = cellsValue.map((entry: unknown, index: number) => {
    if (!isRecord(entry)) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame cell ${index} is not an object`,
        artifactPath,
      );
    }
    const kind = entry.kind;
    const spanIdValue = entry.span_id ?? entry.spanId ?? null;
    const headOffsetValue = entry.head_offset ?? entry.headOffset ?? null;
    if (kind !== "empty" && kind !== "head" && kind !== "continuation") {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame cell ${index} has an unsupported kind`,
        artifactPath,
      );
    }
    const spanId =
      spanIdValue === null || spanIdValue === undefined
        ? null
        : nativeFrameUint64(spanIdValue, `native frame cell ${index} span ID`, artifactPath);
    const headOffset =
      headOffsetValue === null || headOffsetValue === undefined
        ? null
        : nativeFramePositiveOffset(
            headOffsetValue,
            `native frame cell ${index} offset`,
            artifactPath,
          );
    if (
      (kind === "empty" && (spanId !== null || headOffset !== null)) ||
      (kind === "head" && (spanId === null || headOffset !== null)) ||
      (kind === "continuation" &&
        (spanId === null || headOffset === null || headOffset < 1)) ||
      (spanId !== null && !spanIds.has(spanId))
    ) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame cell ${index} has inconsistent span metadata`,
        artifactPath,
      );
    }
    return Object.freeze({ kind, spanId, headOffset });
  });
  const cursorValue = value.cursor;
  let cursor: NativeFrameCursor | null = null;
  if (cursorValue !== null && cursorValue !== undefined) {
    if (!isRecord(cursorValue)) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native frame cursor is not an object",
        artifactPath,
      );
    }
    const shape = cursorValue.shape;
    if (shape !== "bar" && shape !== "block" && shape !== "underline") {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native frame cursor shape is invalid",
        artifactPath,
      );
    }
    if (typeof cursorValue.visible !== "boolean") {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native frame cursor visibility is invalid",
        artifactPath,
      );
    }
    cursor = Object.freeze({
      column: nativeFrameCoordinate(
        cursorValue.column,
        columns,
        "native frame cursor column",
        artifactPath,
      ),
      row: nativeFrameCoordinate(
        cursorValue.row,
        rows,
        "native frame cursor row",
        artifactPath,
      ),
      visible: cursorValue.visible,
      shape,
    });
  }
  return Object.freeze({
    frameHash,
    columns,
    rows,
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
    cursor,
  });
}

function nativeFrameCoordinate(
  value: unknown,
  dimension: number,
  label: string,
  artifactPath: string,
): number {
  if (!isSafeCount(value) || value >= dimension) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is outside the frame viewport`,
      artifactPath,
    );
  }
  return value;
}

function nativeFramePositiveOffset(value: unknown, label: string, artifactPath: string): number {
  if (!isSafeCount(value) || value < 1 || value > MAX_NATIVE_FRAME_DIMENSION) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is outside the native frame limit`,
      artifactPath,
    );
  }
  return value;
}

function nativeAppliedCommit(value: unknown, artifactPath: string): NativeAppliedCommit | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid applied commit witness",
      artifactPath,
    );
  }
  const transaction = value.transaction;
  const sessionGeneration = value.session_generation ?? value.sessionGeneration;
  const sceneRevision = value.scene_revision ?? value.sceneRevision;
  const rootEpoch = value.root_epoch ?? value.rootEpoch;
  const frame = value.frame;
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
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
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
    ...(typeof frame === "string" && frame.length > 0 ? { frame } : {}),
    ...(geometry === null ? {} : { geometry }),
    ...(nativeFrame === null ? {} : { nativeFrame }),
  });
}

function nativeSemanticEvents(
  value: unknown,
  artifactPath: string,
): readonly NativeSemanticEvent[] {
  if (!Array.isArray(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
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
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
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
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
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
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned malformed resize acknowledgement fields",
      artifactPath,
    );
  }
  return Object.freeze({ columns, rows, sequence, woke });
}

function nativeRevision(value: unknown, artifactPath: string): string | null {
  if (value !== null && typeof value !== "string") {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid last frame revision",
      artifactPath,
    );
  }
  return value;
}

type NativeOptionalSessionMethods = Pick<
  NativeSessionHandle,
  | "pendingReadyEvents"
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

function nativeOptionalSessionMethods(
  value: NativeSessionValue,
  artifactPath: string,
): NativeOptionalSessionMethods {
  const commitWithContext = value.commit_with_context ?? value.commitWithContext;
  const drainInputEventsWithProvenance =
    value.drain_input_events_with_provenance ?? value.drainInputEventsWithProvenance;
  const feedInputWithAdmission = value.feed_input_with_admission ?? value.feedInputWithAdmission;
  const eof = value.eof;
  const signal = value.signal;
  const composition = value.composition;
  const lastAppliedCommit = value.last_applied_commit ?? value.lastAppliedCommit;
  const pendingReadyEvents = value.pending_ready_events ?? value.pendingReadyEvents;
  const pendingReadyInputEvents = value.pending_ready_input_events ?? value.pendingReadyInputEvents;
  return {
    ...(isFunction(pendingReadyEvents)
      ? {
          pendingReadyEvents(): number {
            return nativeCount(pendingReadyEvents.call(value), "ready event count", artifactPath);
          },
        }
      : {}),
    ...(isFunction(pendingReadyInputEvents)
      ? {
          pendingReadyInputEvents(): number {
            return nativeCount(
              pendingReadyInputEvents.call(value),
              "ready input count",
              artifactPath,
            );
          },
        }
      : {}),
    ...(isFunction(commitWithContext)
      ? {
          commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
            return nativeCommitAcknowledgement(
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
              ),
              artifactPath,
            );
          },
        }
      : {}),
    ...(isFunction(drainInputEventsWithProvenance)
      ? {
          drainInputEventsWithProvenance(maximum: number): NativeInputDrain {
            return nativeInputDrain(
              drainInputEventsWithProvenance.call(value, maximum),
              artifactPath,
              invalidNativeArtifact,
            );
          },
        }
      : {}),
    ...(isFunction(feedInputWithAdmission)
      ? {
          feedInputWithAdmission(bytes: Uint8Array): NativeInputFeedAcknowledgement {
            return nativeInputFeedAcknowledgement(
              feedInputWithAdmission.call(value, bytes),
              artifactPath,
              invalidNativeArtifact,
            );
          },
        }
      : {}),
    ...(isFunction(eof)
      ? {
          eof(): NativeInputFeedAcknowledgement {
            return nativeInputFeedAcknowledgement(
              eof.call(value),
              artifactPath,
              invalidNativeArtifact,
            );
          },
        }
      : {}),
    ...(isFunction(signal)
      ? {
          signal(signalName: InputParserSignal): NativeInputFeedAcknowledgement {
            return nativeInputFeedAcknowledgement(
              signal.call(value, signalName),
              artifactPath,
              invalidNativeArtifact,
            );
          },
        }
      : {}),
    ...(isFunction(composition)
      ? {
          composition(
            phase: InputCompositionPhase,
            preedit: string,
            cursor: number,
          ): NativeInputFeedAcknowledgement {
            return nativeInputFeedAcknowledgement(
              composition.call(value, phase, preedit, cursor),
              artifactPath,
              invalidNativeArtifact,
            );
          },
        }
      : {}),
    ...nativeOptionalAppliedCommit(lastAppliedCommit, value, artifactPath),
    ...nativeOptionalOutputMethods(value, artifactPath, invalidNativeArtifact),
  };
}

function nativeOptionalAppliedCommit(
  value: unknown,
  session: NativeSessionValue,
  artifactPath: string,
): Pick<NativeSessionHandle, "lastAppliedCommit"> {
  if (!isFunction(value)) return {};
  return {
    lastAppliedCommit(): NativeAppliedCommit | null {
      return nativeAppliedCommit(value.call(session), artifactPath);
    },
  };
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
    ...nativeOptionalSessionMethods(value, artifactPath),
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
      return nativeCommitAcknowledgement(commit.call(value, bytes), artifactPath);
    },
    drainEvents(maximum: number): readonly NativeSemanticEvent[] {
      return nativeSemanticEvents(drainEvents.call(value, maximum), artifactPath);
    },
    pendingEvents(): number {
      return nativeCount(pendingEvents.call(value), "pending event count", artifactPath);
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
      return nativeCount(pendingInputEvents.call(value), "pending input count", artifactPath);
    },
    resize(columns: number, rows: number): NativeResizeAcknowledgement {
      return nativeResizeAcknowledgement(resize.call(value, columns, rows), artifactPath);
    },
    drainOutput(maximum: number): Uint8Array {
      const result: unknown = drainOutput.call(value, maximum);
      return nativeBytes(result, "terminal output drain", artifactPath);
    },
    pendingOutput(): number {
      return nativeCount(pendingOutput.call(value), "pending output count", artifactPath);
    },
    lastFrameRevision(): string | null {
      return nativeRevision(lastFrameRevision.call(value), artifactPath);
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
      return nativeCount(wakeCount.call(value), "wake count", artifactPath);
    },
  });
}

export function asNativeBinding(value: unknown, artifactPath: string): NativeBinding {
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
        installNativeLoadedSessionMethods(this, this.#handle);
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

      pendingReadyEvents(): number {
        return this.#handle.pendingReadyEvents?.() ?? this.#handle.pendingEvents();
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

      pendingReadyInputEvents(): number {
        return this.#handle.pendingReadyInputEvents?.() ?? this.#handle.pendingInputEvents();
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
