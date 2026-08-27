import type { TerminalTransaction } from "@sytui/spec";

import type { NodeHostWriteReceipt } from "./host-node-contracts.ts";
import { toHostError } from "./host-node-validation.ts";
import type { NativeOutputCorrelationRegistry } from "./native-output-correlation.ts";
import {
  invalidNativeOutputReceipt,
  isCompleteNativeOutputReceipt,
  nativeSuppressedWriteReceipt,
  normalizeNativeOutputWatermark,
  type NativeOutputBarrierQueue,
  type NativeOutputWatermarkInput,
} from "./native-output.ts";
import type { SessionOutputReceipt, TerminalSession } from "./session.ts";

export function nativeSuppressedWrite(
  transaction: TerminalTransaction,
  session: TerminalSession,
  correlations: NativeOutputCorrelationRegistry,
  barriers: NativeOutputBarrierQueue,
): Promise<NodeHostWriteReceipt> {
  const rootEpoch = correlations.rootEpoch(transaction.targetFrameId);
  if (rootEpoch === undefined) {
    barriers.register(transaction.transactionId);
  } else {
    barriers.registerPending(transaction.transactionId, transaction.targetFrameId, rootEpoch);
  }
  return Promise.resolve(nativeSuppressedWriteReceipt(transaction, session.snapshot));
}

export async function nativeOutputWrite(
  bytes: Uint8Array,
  watermark: NativeOutputWatermarkInput | undefined,
  session: TerminalSession,
  sequence: number,
  setSequence: (sequence: number) => void,
  barriers: NativeOutputBarrierQueue,
): Promise<NodeHostWriteReceipt> {
  const normalizedWatermark =
    watermark === undefined ? undefined : normalizeNativeOutputWatermark(watermark);
  const targetFrameId = `native-${sequence}`;
  let receipt: SessionOutputReceipt;
  try {
    receipt = await session.send({
      transactionId: targetFrameId,
      targetFrameId,
      bytes,
      routeGeneration: session.snapshot.routeGeneration,
      completeFrame: true,
    });
  } catch (cause: unknown) {
    const error = toHostError("write native terminal output", cause);
    barriers.rejectAll(error);
    throw error;
  }
  if (!isCompleteNativeOutputReceipt(receipt, targetFrameId, bytes.byteLength)) {
    const error = invalidNativeOutputReceipt(targetFrameId);
    barriers.rejectAll(error);
    throw error;
  }
  if (normalizedWatermark !== undefined) barriers.complete(normalizedWatermark);
  setSequence(sequence);
  return Object.freeze({
    probeError: null,
    probeReadiness: "not-requested" as const,
    session: receipt,
  });
}
