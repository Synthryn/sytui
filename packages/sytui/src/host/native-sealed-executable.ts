import { isNativeUint8Array } from "./native-safe.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeBindingCandidate, NativeSealedExecutable } from "./native-session-types.ts";

const REQUIRED_LINUX_SEALS = 0x0f;

export function sealedExecutableFactory(
  candidate: NativeBindingCandidate,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): {
  readonly createSealedExecutable?: (this: unknown, bytes: Uint8Array) => NativeSealedExecutable;
} {
  const value = candidate.create_sealed_executable ?? candidate.createSealedExecutable;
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
      const fd = result.fd;
      const size = result.size;
      const sha256 = result.sha256;
      const seals = result.seals;
      if (
        typeof fd !== "number" ||
        !Number.isSafeInteger(fd) ||
        fd < 0 ||
        typeof size !== "number" ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        typeof sha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(sha256) ||
        typeof seals !== "number" ||
        !Number.isSafeInteger(seals) ||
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
