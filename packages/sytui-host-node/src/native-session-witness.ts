import { nativeAppliedCommit } from "./native-applied-commit.ts";
import type {
  NativeAppliedCommit,
  NativeResizeAcknowledgement,
  NativeSemanticEvent,
} from "./native-public-types.ts";
export { nativeAppliedCommit };

type InvalidArtifact = (message: string, artifactPath: string) => Error;

export function nativeSemanticEvents(
  value: unknown,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
  retainWitness?: (applied: NativeAppliedCommit) => void,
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
      if (applied !== null) retainWitness?.(applied);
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
