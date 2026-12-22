import type { NativeSessionHandle } from "./native-public-types.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
type NativeRecoveryMethod = (...args: readonly unknown[]) => unknown;

export type NativeSessionRecoveryValue = Readonly<Record<string, unknown>> & {
  readonly failedCommitTransaction?: NativeRecoveryMethod;
  readonly failedCommitRequiresRecovery?: NativeRecoveryMethod;
  readonly outputRecoveryTransaction?: NativeRecoveryMethod;
};

export function nativeOptionalOutputRecoveryTransaction(
  value: NativeSessionRecoveryValue,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
  receiverGuard: (receiver: unknown) => void,
): Pick<NativeSessionHandle, "outputRecoveryTransaction"> {
  const outputRecoveryTransaction = value.outputRecoveryTransaction;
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
  receiverGuard: (receiver: unknown) => void,
): Pick<NativeSessionHandle, "failedCommitRequiresRecovery"> {
  const failedCommitRequiresRecovery = value.failedCommitRequiresRecovery;
  if (typeof failedCommitRequiresRecovery !== "function") return {};
  return {
    failedCommitRequiresRecovery(this: unknown): boolean {
      receiverGuard(this);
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
  receiverGuard: (receiver: unknown) => void,
): Pick<NativeSessionHandle, "failedCommitTransaction"> {
  const failedCommitTransaction = value.failedCommitTransaction;
  if (typeof failedCommitTransaction !== "function") return {};
  return {
    failedCommitTransaction(this: unknown): string | null {
      receiverGuard(this);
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
