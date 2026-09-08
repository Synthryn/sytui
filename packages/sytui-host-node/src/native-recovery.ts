import type { NativeSessionHandle } from "./native-public-types.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
type NativeRecoveryMethod = (...args: readonly unknown[]) => unknown;

export type NativeSessionRecoveryValue = Readonly<Record<string, unknown>> & {
  readonly failed_commit_transaction?: NativeRecoveryMethod;
  readonly failedCommitTransaction?: NativeRecoveryMethod;
  readonly failed_commit_requires_recovery?: NativeRecoveryMethod;
  readonly failedCommitRequiresRecovery?: NativeRecoveryMethod;
  readonly output_recovery_transaction?: NativeRecoveryMethod;
  readonly outputRecoveryTransaction?: NativeRecoveryMethod;
};

export function nativeOptionalOutputRecoveryTransaction(
  value: NativeSessionRecoveryValue,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
  receiverGuard: (receiver: unknown) => void,
): Pick<NativeSessionHandle, "outputRecoveryTransaction"> {
  const outputRecoveryTransaction =
    value.output_recovery_transaction ?? value.outputRecoveryTransaction;
  if (typeof outputRecoveryTransaction !== "function") return {};
  return {
    outputRecoveryTransaction(this: unknown): string | null {
      receiverGuard(this);
      const result: unknown = outputRecoveryTransaction.call(value);
      if (result !== null && typeof result !== "string") {
        throw invalidArtifact(
          "the artifact returned an invalid output recovery transaction",
          artifactPath,
        );
      }
      return result;
    },
  };
}

export function nativeOptionalFailedCommitRecovery(
  value: NativeSessionRecoveryValue,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "failedCommitRequiresRecovery"> {
  const failedCommitRequiresRecovery =
    value.failed_commit_requires_recovery ?? value.failedCommitRequiresRecovery;
  if (typeof failedCommitRequiresRecovery !== "function") return {};
  return {
    failedCommitRequiresRecovery(): boolean {
      const result: unknown = failedCommitRequiresRecovery.call(value);
      if (typeof result !== "boolean") {
        throw invalidArtifact(
          "the artifact returned an invalid failed commit recovery state",
          artifactPath,
        );
      }
      return result;
    },
  };
}

export function nativeOptionalFailedCommitTransaction(
  value: NativeSessionRecoveryValue,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "failedCommitTransaction"> {
  const failedCommitTransaction = value.failed_commit_transaction ?? value.failedCommitTransaction;
  if (typeof failedCommitTransaction !== "function") return {};
  return {
    failedCommitTransaction(): string | null {
      const result: unknown = failedCommitTransaction.call(value);
      if (result !== null && typeof result !== "string") {
        throw invalidArtifact(
          "the artifact returned an invalid failed commit transaction",
          artifactPath,
        );
      }
      return result;
    },
  };
}
