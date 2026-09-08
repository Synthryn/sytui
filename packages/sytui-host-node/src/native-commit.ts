import type {
  NativeAnsiSpan,
  NativeAppliedCommit,
  NativeCommitAcknowledgement,
  NativeCommitContext,
  NativeSessionHandle,
} from "./native.ts";
import { parseNativeGeometry } from "./native-geometry.ts";
import { nativeFrameSnapshot } from "./native-frame.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

// Native output and its display ranges share the same bounded byte budget.
const MAX_NATIVE_ANSI_BYTES = 4 * 1024 * 1024;
const MAX_NATIVE_ANSI_SPANS = MAX_NATIVE_ANSI_BYTES;

export function nativeCommitAcknowledgement(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeCommitAcknowledgement {
  if (!isRecord(value) || typeof value.accepted !== "boolean") {
    throw invalidArtifact("the artifact returned an invalid commit acknowledgement", artifactPath);
  }
  const { transaction, queued, woke } = value;
  if (
    typeof transaction !== "string" ||
    typeof queued !== "number" ||
    !Number.isSafeInteger(queued) ||
    queued < 0 ||
    typeof woke !== "boolean"
  ) {
    throw invalidArtifact(
      "the artifact returned malformed commit acknowledgement fields",
      artifactPath,
    );
  }
  return Object.freeze({ accepted: value.accepted, transaction, queued, woke });
}

export function nativeOptionalCommitWithContext(
  value: Readonly<Record<string, unknown>>,
  commitWithContext: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "commitWithContext"> {
  if (typeof commitWithContext !== "function") return {};
  return {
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
          context.overlays,
          context.colorDepth,
          context.noColor,
          context.profile,
          context.unicodeProfile,
          context.capabilitySnapshot,
          context.styleStates,
          context.reducedMotion,
          context.modes,
          context.fullFrame,
          context.recoveryOfTransaction,
        ),
        artifactPath,
        invalidArtifact,
      );
    },
  };
}

export function nativeAppliedCommit(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeAppliedCommit | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw invalidArtifact("the artifact returned an invalid applied commit witness", artifactPath);
  }
  const transaction = value.transaction;
  const sessionGeneration = value.session_generation ?? value.sessionGeneration;
  const sceneRevision = value.scene_revision ?? value.sceneRevision;
  const rootEpoch = value.root_epoch ?? value.rootEpoch;
  const frame = value.frame;
  const columns = value.columns;
  const rows = value.rows;
  const ansiSpansValue = value.ansi_spans ?? value.ansiSpans;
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
    throw invalidArtifact(
      "the artifact returned malformed applied commit witness fields",
      artifactPath,
    );
  }
  const geometry = parseNativeGeometry(value.geometry, artifactPath, invalidArtifact);
  const nativeFrame = nativeFrameSnapshot(value.native_frame ?? value.nativeFrame, artifactPath);
  const ansiSpans =
    ansiSpansValue === undefined
      ? undefined
      : nativeAnsiSpans(ansiSpansValue, columns, rows, artifactPath, invalidArtifact);
  return Object.freeze({
    transaction,
    sessionGeneration,
    sceneRevision,
    rootEpoch,
    columns,
    rows,
    ...(typeof frame === "string" && frame.length > 0 ? { frame } : {}),
    ...(ansiSpans === undefined ? {} : { ansiSpans }),
    ...(geometry === null ? {} : { geometry }),
    ...(nativeFrame === null ? {} : { nativeFrame }),
  });
}

function nativeAnsiSpans(
  value: unknown,
  columns: number,
  rows: number,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): readonly NativeAnsiSpan[] {
  // A display range is not necessarily one cell: native output may carry many
  // ranges for a large viewport or for a frame with dense style transitions.
  // The output byte budget is the authoritative bound; deriving a smaller
  // limit from the viewport rejects valid native evidence before diagnostics
  // can consume the applied witness.
  if (!Array.isArray(value) || value.length > MAX_NATIVE_ANSI_SPANS) {
    throw invalidArtifact("the artifact returned an invalid native ANSI span list", artifactPath);
  }
  return Object.freeze(
    value.map((candidate: unknown) => {
      if (!isRecord(candidate)) {
        throw invalidArtifact("the artifact returned an invalid native ANSI span", artifactPath);
      }
      const row = candidate.row;
      const column = candidate.column;
      const width = candidate.width;
      const start = candidate.start ?? candidate.byte_start;
      const end = candidate.end ?? candidate.byte_end;
      if (
        !isSafeCount(row) ||
        !isSafeCount(column) ||
        !isSafeCount(width) ||
        width === 0 ||
        row >= rows ||
        column >= columns ||
        width > columns - column ||
        !isSafeCount(start) ||
        !isSafeCount(end) ||
        start >= end ||
        end > MAX_NATIVE_ANSI_BYTES
      ) {
        throw invalidArtifact(
          "the artifact returned malformed native ANSI span fields",
          artifactPath,
        );
      }
      return Object.freeze({ row, column, width, start, end });
    }),
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
