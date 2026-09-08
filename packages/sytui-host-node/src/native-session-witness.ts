import { parseNativeGeometry } from "./native-geometry.ts";
import { nativeFrameSnapshot } from "./native-frame.ts";
import type {
  NativeAppliedCommit,
  NativeAnsiSpan,
  NativeResizeAcknowledgement,
  NativeSemanticEvent,
} from "./native-public-types.ts";

type InvalidArtifact = (message: string, artifactPath: string) => Error;

export function nativeAppliedCommit(
  value: unknown,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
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

const MAX_NATIVE_ANSI_BYTES = 4 * 1024 * 1024;
// Display ranges may be denser than one range per cell. Bound them by the
// same byte budget as native output instead of the applied viewport size.
const MAX_NATIVE_ANSI_SPANS = MAX_NATIVE_ANSI_BYTES;

function nativeAnsiSpans(
  value: unknown,
  columns: number,
  rows: number,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): readonly NativeAnsiSpan[] {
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

export function nativeSemanticEvents(
  value: unknown,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): readonly NativeSemanticEvent[] {
  if (!Array.isArray(value)) {
    throw invalidArtifact("the artifact returned a non-array event drain result", artifactPath);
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
        throw invalidArtifact("the artifact returned a malformed semantic event", artifactPath);
      }
      const applied = nativeAppliedCommit(event.applied, artifactPath, invalidArtifact);
      return Object.freeze({
        kind: "commit" as const,
        transaction: event.transaction,
        nodeCount,
        ...(applied === null ? {} : { applied }),
      });
    }),
  );
}

export function nativeResizeAcknowledgement(
  value: unknown,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): NativeResizeAcknowledgement {
  if (!isRecord(value)) {
    throw invalidArtifact("the artifact returned an invalid resize acknowledgement", artifactPath);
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
    throw invalidArtifact(
      "the artifact returned malformed resize acknowledgement fields",
      artifactPath,
    );
  }
  return Object.freeze({ columns, rows, sequence, woke });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
