import { nativeAppliedCommit } from "./native-applied-commit.ts";
import type { NativeFrameFetch } from "./native-frame.ts";
import type { NativeGeometryAssembler } from "./native-geometry-assembler.ts";
import type {
  NativeAppliedCommit,
  NativeResizeAcknowledgement,
  NativeSemanticEvent,
  NativeStyleDiagnostic,
} from "./native-public-types.ts";
export { nativeAppliedCommit };

type InvalidArtifact = (message: string, artifactPath: string) => Error;

export function nativeSemanticEvents(
  value: unknown,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
  retainWitness?: (applied: NativeAppliedCommit) => void,
  geometryAssembler?: NativeGeometryAssembler,
  fetchFrame?: NativeFrameFetch,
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
      const applied = nativeAppliedCommit(
        event.applied,
        artifactPath,
        invalidArtifact,
        geometryAssembler,
        fetchFrame,
      );
      if (applied !== null) retainWitness?.(applied);
      const styleDiagnostics = nativeStyleDiagnostics(event, artifactPath, invalidArtifact);
      return Object.freeze({
        kind: "commit" as const,
        transaction: event.transaction,
        nodeCount,
        ...(applied === null ? {} : { applied }),
        ...(styleDiagnostics.length === 0
          ? {}
          : { styleDiagnostics: Object.freeze(styleDiagnostics) }),
      });
    }),
  );
}

/** The diagnostics the commit event carries; absent or null means none. */
function nativeStyleDiagnostics(
  event: Readonly<Record<string, unknown>>,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): NativeStyleDiagnostic[] {
  const raw = event.styleDiagnostics ?? event.style_diagnostics;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw invalidArtifact("the artifact returned malformed style diagnostics", artifactPath);
  }
  return raw.map((entry: unknown) => nativeStyleDiagnostic(entry, artifactPath, invalidArtifact));
}

function nativeStyleDiagnostic(
  raw: unknown,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): NativeStyleDiagnostic {
  if (!isRecord(raw)) {
    throw invalidArtifact("the artifact returned a malformed style diagnostic", artifactPath);
  }
  const { handle, candidate, property, value, code, reason, remedy } = raw;
  const programId = raw.programId ?? raw.program_id;
  if (
    typeof handle !== "string" ||
    !isSafeCount(programId) ||
    typeof candidate !== "string" ||
    typeof property !== "string" ||
    typeof value !== "string" ||
    typeof code !== "string" ||
    typeof reason !== "string" ||
    typeof remedy !== "string"
  ) {
    throw invalidArtifact("the artifact returned a malformed style diagnostic", artifactPath);
  }
  return Object.freeze({ handle, programId, candidate, property, value, code, reason, remedy });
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
