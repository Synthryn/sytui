import type { NativeOutputWatermark, NodeHostWriteReceipt } from "./host/index.ts";
import { isRecord } from "./runtime/guards.ts";

export type NativeOutputHandler = (
  bytes: Uint8Array,
  watermark?: NativeOutputWatermark,
) => NodeHostWriteReceipt | PromiseLike<NodeHostWriteReceipt>;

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
