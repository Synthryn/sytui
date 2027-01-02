import type { NativeAnsiSpan, NativeAppliedCommit } from "./native-public-types.ts";
import { parseNativeGeometry } from "./native-geometry.ts";
import type { NativeGeometryAssembler } from "./native-geometry-assembler.ts";
import { nativeFrameSnapshot, type NativeFrameFetch } from "./native-frame.ts";
import { isRecord, isSafeCount } from "../runtime/guards.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

// Native output and its display ranges share the same bounded byte budget.
const MAX_NATIVE_ANSI_BYTES = 4 * 1024 * 1024;
const MAX_NATIVE_ANSI_SPANS = MAX_NATIVE_ANSI_BYTES;

export function nativeAppliedCommit(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
  geometryAssembler?: NativeGeometryAssembler,
  fetchFrame?: NativeFrameFetch,
): NativeAppliedCommit | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw invalidArtifact("the artifact returned an invalid applied commit witness", artifactPath);
  }
  const transaction = value.transaction;
  const sessionGeneration = value.sessionGeneration;
  const sceneRevision = value.sceneRevision;
  const rootEpoch = value.rootEpoch;
  const frame = value.frame;
  const columns = value.columns;
  const rows = value.rows;
  const ansiSpansValue = value.ansiSpans;
  const motionWake = value.motionWakeDelayMicros;
  const contentRows = value.contentRows;
  const presented = value.presented;
  if (
    typeof transaction !== "string" ||
    typeof sessionGeneration !== "string" ||
    typeof sceneRevision !== "string" ||
    typeof rootEpoch !== "string" ||
    !isPositiveCount(columns) ||
    !isPositiveCount(rows) ||
    (presented !== undefined && typeof presented !== "boolean") ||
    (contentRows !== undefined && (!isSafeCount(contentRows) || contentRows > rows)) ||
    (motionWake !== undefined &&
      motionWake !== null &&
      (typeof motionWake !== "string" || !/^\d+$/u.test(motionWake)))
  ) {
    throw invalidArtifact(
      "the artifact returned malformed applied commit witness fields",
      artifactPath,
    );
  }
  const lists = nodeLists(value, artifactPath, invalidArtifact);
  const geometry =
    geometryAssembler === undefined
      ? parseNativeGeometry(value.geometry, artifactPath, invalidArtifact)
      : geometryAssembler.apply(value.geometry, artifactPath, invalidArtifact);
  const nativeFrame = nativeFrameSnapshot(value.nativeFrame, artifactPath, fetchFrame);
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
    ...(contentRows === undefined ? {} : { contentRows }),
    ...(presented === undefined ? {} : { presented }),
    ...(typeof frame === "string" && frame.length > 0 ? { frame } : {}),
    ...(ansiSpans === undefined ? {} : { ansiSpans }),
    ...(typeof motionWake === "string" ? { motionWakeDelayMicros: motionWake } : {}),
    ...lists,
    ...(geometry === null ? {} : { geometry }),
    ...(nativeFrame === null ? {} : { nativeFrame }),
  });
}

function isNodeId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d*$/u.test(value);
}

/** The lists of nodes a commit names, and how a malformed one is reported; an empty one is left out. */
const NODE_LISTS = [
  ["settledExits", "settled exits"],
  ["revealed", "revealed containers"],
] as const;

function nodeLists(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeAppliedCommit, (typeof NODE_LISTS)[number][0]> {
  const lists: { settledExits?: readonly string[]; revealed?: readonly string[] } = {};
  for (const [name, what] of NODE_LISTS) {
    const nodes = value[name];
    if (nodes === undefined) continue;
    if (!Array.isArray(nodes) || !nodes.every(isNodeId)) {
      throw invalidArtifact(`the artifact returned malformed ${what}`, artifactPath);
    }
    if (nodes.length > 0) lists[name] = nodes;
  }
  return lists;
}

function isPositiveCount(value: unknown): value is number {
  return isSafeCount(value) && value !== 0;
}

function nativeAnsiSpans(
  value: unknown,
  columns: number,
  rows: number,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): readonly NativeAnsiSpan[] {
  // Spans can outnumber cells, so only the output byte budget bounds them.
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
      const start = candidate.start;
      const end = candidate.end;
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
