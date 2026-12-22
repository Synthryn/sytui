import { isNativeUint8Array } from "../runtime/native-safe.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeBindingCandidate, NativeSealedExecutable } from "./native-session-types.ts";
import { isRecord, isSafeCount } from "../runtime/guards.ts";

const REQUIRED_LINUX_SEALS = 0x0f;

export function sealedExecutableFactory(
  candidate: NativeBindingCandidate,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): {
  readonly createSealedExecutable?: (this: unknown, bytes: Uint8Array) => NativeSealedExecutable;
} {
  const value = candidate.createSealedExecutable;
  if (typeof value !== "function") return {};
  return {
    createSealedExecutable(this: unknown, bytes: Uint8Array): NativeSealedExecutable {
      receiverGuard(this);
      if (!isNativeUint8Array(bytes)) {
        throw invalidArtifact("sealed executable creation requires a byte array", artifactPath);
      }
      const result = value.call(candidate, bytes);
      if (!isRecord(result)) {
        throw invalidArtifact("sealed executable creation returned no metadata", artifactPath);
      }
      const { fd, size, sha256, seals } = result;
      if (
        !isSafeCount(fd) ||
        !isSafeCount(size) ||
        typeof sha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(sha256) ||
        seals !== REQUIRED_LINUX_SEALS
      ) {
        throw invalidArtifact(
          "sealed executable creation returned malformed metadata",
          artifactPath,
        );
      }
      return Object.freeze({ fd, size, sha256, seals });
    },
  };
}
