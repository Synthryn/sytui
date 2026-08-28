import type {
  InputInteractionArtifactSnapshot,
  NativeOutputWatermark,
  NativeTargetBinding,
  NodeHostWriteReceipt,
} from "@sytui/host-node";
import { isNativeError } from "./native-safe.ts";

const MAX_NATIVE_TARGET_BINDINGS = 65_536;

export type NativeOutputHandler = (
  bytes: Uint8Array,
  watermark?: NativeOutputWatermark,
) => NodeHostWriteReceipt | PromiseLike<NodeHostWriteReceipt>;

export function nativeError(value: unknown): Error {
  return isNativeError(value)
    ? value
    : new Error("native facade operation failed", { cause: value });
}

export function nativeTargetBindings(
  handles: ReadonlyMap<string, { readonly node: bigint; readonly generation: bigint }>,
  artifacts: InputInteractionArtifactSnapshot,
  targetIdentities?: ReadonlyMap<string, string>,
): readonly NativeTargetBinding[] {
  if (
    handles.size > MAX_NATIVE_TARGET_BINDINGS ||
    artifacts.targets.length > MAX_NATIVE_TARGET_BINDINGS
  ) {
    throw new Error("native target binding map exceeds its bounded limit");
  }
  if (targetIdentities === undefined || targetIdentities.size === 0) return Object.freeze([]);
  return Object.freeze(
    artifacts.targets.map((target) => {
      const semanticId = target.nodeId.toString(10);
      const hostIdentity = targetIdentities.get(semanticId);
      if (hostIdentity === undefined) {
        throw new Error(`native target identity ${semanticId} is missing from semantic projection`);
      }
      const handle = handles.get(hostIdentity);
      if (handle === undefined) {
        throw new Error(`native target identity ${semanticId} has no retained host handle`);
      }
      return Object.freeze({
        publicNode: semanticId,
        nativeNode: handle.node.toString(10),
        generation: handle.generation.toString(10),
      });
    }),
  );
}

export function assertNativeOutputReceipt(
  receipt: unknown,
  bytes: Uint8Array,
  expectedFrameId: string,
): asserts receipt is NodeHostWriteReceipt {
  if (!isRecord(receipt) || !isRecord(receipt.session)) {
    throw new Error("native facade output writer did not return a receipt");
  }
  const session = receipt.session;
  const writer = session.writer;
  if (
    receipt.probeError !== null ||
    receipt.probeReadiness !== "not-requested" ||
    !isRecord(writer) ||
    session.transactionId !== expectedFrameId ||
    session.targetFrameId !== expectedFrameId ||
    session.baselineFrameId !== expectedFrameId ||
    session.outcome !== "completed" ||
    session.acceptedByteOffset !== bytes.byteLength ||
    session.recoveryState !== "none" ||
    session.state !== "active" ||
    writer.transactionId !== expectedFrameId ||
    writer.outcome !== "completed" ||
    writer.acceptedByteOffset !== bytes.byteLength ||
    writer.writerState !== "idle" ||
    writer.error !== null
  ) {
    throw new Error(
      `native facade output writer rejected ${expectedFrameId}; evidence publication stopped`,
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
