import { isNativeUint8Array } from "./native-safe.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeBindingCandidate } from "./native-session-types.ts";

type InvalidArtifact = (message: string, artifactPath: string) => Error;

export interface NativeStyleBundleMetadata {
  readonly revision: string;
  readonly bytes: number;
  readonly inputIdentity: string;
}

export function styleBundleValidator(
  candidate: NativeBindingCandidate,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: InvalidArtifact,
): {
  readonly validateStyleBundle?: (this: unknown, bytes: Uint8Array) => NativeStyleBundleMetadata;
} {
  const value = candidate.validate_style_bundle ?? candidate.validateStyleBundle;
  if (typeof value !== "function") return {};
  return {
    validateStyleBundle(this: unknown, bytes: Uint8Array): NativeStyleBundleMetadata {
      receiverGuard(this);
      if (!isNativeUint8Array(bytes)) {
        throw invalidArtifact("style bundle validation requires a byte array", artifactPath);
      }
      const metadata = value.call(candidate, bytes);
      const inputIdentity = isRecord(metadata)
        ? (metadata.input_identity ?? metadata.inputIdentity)
        : undefined;
      if (
        !isRecord(metadata) ||
        typeof metadata.revision !== "string" ||
        !/^\d+\.\d+$/u.test(metadata.revision) ||
        typeof metadata.bytes !== "number" ||
        !Number.isSafeInteger(metadata.bytes) ||
        metadata.bytes < 0 ||
        typeof inputIdentity !== "string" ||
        !/^[a-f0-9]{16}$/u.test(inputIdentity)
      ) {
        throw invalidArtifact("style bundle validator returned malformed metadata", artifactPath);
      }
      return {
        revision: metadata.revision,
        bytes: metadata.bytes,
        inputIdentity,
      };
    },
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
