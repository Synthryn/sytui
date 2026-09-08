import type { NativeOutputChunk, NativeSessionHandle } from "./native-public-types.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import { isNativeUint8Array } from "./native-safe.ts";

type NativeArtifactError = (message: string, artifactPath: string) => Error;

type NativeOutputMethods = Pick<
  NativeSessionHandle,
  "peekOutputWithProvenance" | "drainOutputWithProvenance"
>;

export function nativeOutputChunk(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactError,
): NativeOutputChunk | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw invalidArtifact("the artifact returned an invalid output chunk witness", artifactPath);
  }
  const bytes = nativeBytes(value.bytes, artifactPath, invalidArtifact);
  const transaction = value.transaction;
  const frame = value.frame;
  const rootEpoch = value.root_epoch ?? value.rootEpoch;
  const offset = value.offset;
  const total = value.total;
  if (
    typeof transaction !== "string" ||
    transaction.length === 0 ||
    typeof frame !== "string" ||
    frame.length === 0 ||
    typeof rootEpoch !== "string" ||
    rootEpoch.length === 0 ||
    !isSafeCount(offset) ||
    !isSafeCount(total) ||
    offset > total ||
    bytes.byteLength > total - offset
  ) {
    throw invalidArtifact(
      "the artifact returned malformed output chunk witness fields",
      artifactPath,
    );
  }
  return Object.freeze({ bytes, transaction, frame, rootEpoch, offset, total });
}

export function nativeOptionalOutputMethods(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  invalidArtifact: NativeArtifactError,
  receiverGuard: NativeSessionReceiverGuard,
): NativeOutputMethods {
  const peek = value.peek_output_with_provenance ?? value.peekOutputWithProvenance;
  const drain = value.drain_output_with_provenance ?? value.drainOutputWithProvenance;
  return {
    ...(isFunction(peek)
      ? {
          peekOutputWithProvenance(this: unknown): NativeOutputChunk | null {
            receiverGuard(this);
            return nativeOutputChunk(peek.call(value), artifactPath, invalidArtifact);
          },
        }
      : {}),
    ...(isFunction(drain)
      ? {
          drainOutputWithProvenance(this: unknown, maximum: number): NativeOutputChunk | null {
            receiverGuard(this);
            return nativeOutputChunk(drain.call(value, maximum), artifactPath, invalidArtifact);
          },
        }
      : {}),
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function nativeBytes(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactError,
): Uint8Array {
  if (!isNativeUint8Array(value)) {
    throw invalidArtifact(
      "the artifact returned a non-byte result for terminal output chunk",
      artifactPath,
    );
  }
  return new Uint8Array(value);
}
