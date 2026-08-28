import type { NativeAnsiSpan, NativeAppliedCommit } from "./native.ts";
import { parseNativeGeometry } from "./native-geometry.ts";
import { nativeFrameSnapshot } from "./native-frame.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

// Native output and its display ranges share the same bounded byte budget.
const MAX_NATIVE_ANSI_BYTES = 4 * 1024 * 1024;
const MAX_NATIVE_ANSI_SPANS = MAX_NATIVE_ANSI_BYTES;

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
  const frameSpanLimit = Math.min(MAX_NATIVE_ANSI_SPANS, boundedFrameCells(columns, rows));
  if (!Array.isArray(value) || value.length > frameSpanLimit) {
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

function boundedFrameCells(columns: number, rows: number): number {
  return columns > Math.floor(MAX_NATIVE_ANSI_SPANS / rows)
    ? MAX_NATIVE_ANSI_SPANS
    : columns * rows;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
