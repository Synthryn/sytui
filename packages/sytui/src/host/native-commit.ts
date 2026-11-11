import type { NativeCommitAcknowledgement } from "./native-public-types.ts";
export { nativeAppliedCommit } from "./native-applied-commit.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}
