import type { TerminalTransaction } from "../spec/index.ts";

import { NodeTerminalHostError, type NodeHostWriteReceipt } from "./host-node-contracts.ts";
import { toHostError } from "./host-node-validation.ts";
import type { NativeOutputCorrelationRegistry } from "./native-output-correlation.ts";
import {
  invalidNativeOutputReceipt,
  isCompleteNativeOutputReceipt,
  nativeSuppressedWriteReceipt,
  normalizeNativeOutputWatermark,
  type NativeOutputBarrierQueue,
  type OwnedNativeOutputReservation,
  type NativeOutputWatermarkInput,
} from "./native-output.ts";
import type { SessionOutputReceipt, TerminalSession } from "./session.ts";

export function nativeSuppressedWrite(
  transaction: TerminalTransaction,
  session: TerminalSession,
  correlations: NativeOutputCorrelationRegistry,
  barriers: NativeOutputBarrierQueue,
  waitForOutput = false,
): Promise<NodeHostWriteReceipt> {
  const rootEpoch = correlations.peek(transaction.targetFrameId);
  if (rootEpoch === undefined) {
    throw new NodeTerminalHostError(
      "SYTUI_HOST_TRANSACTION_INVALID",
      "a staged native output frame and root epoch correlation",
      `native output frame ${transaction.targetFrameId} was not staged before admission`,
      "stage the public frame/root witness before submitting its terminal transaction",
    );
  }
  try {
    barriers.registerPending(
      transaction.transactionId,
      transaction.targetFrameId,
      rootEpoch,
      waitForOutput,
    );
  } catch (cause: unknown) {
    correlations.cancel({ frame: transaction.targetFrameId, rootEpoch });
    throw cause;
  }
  const consumedRootEpoch = correlations.consume(transaction.targetFrameId);
  if (consumedRootEpoch !== rootEpoch) {
    throw new NodeTerminalHostError(
      "SYTUI_HOST_TRANSACTION_INVALID",
      "an unchanged native output frame and root epoch correlation",
      `native output frame ${transaction.targetFrameId} changed while its barrier was reserved`,
      "discard the route and create a fresh terminal host before retrying native output",
    );
  }
  return Promise.resolve(nativeSuppressedWriteReceipt(transaction, session.snapshot));
}

export function reserveNativePresentation(
  transaction: TerminalTransaction,
  rootEpoch: string,
  session: TerminalSession,
  correlations: NativeOutputCorrelationRegistry,
  barriers: NativeOutputBarrierQueue,
): Readonly<{
  readonly receipt: NodeHostWriteReceipt;
  readonly reservation: OwnedNativeOutputReservation;
}> {
  if (correlations.peek(transaction.targetFrameId) !== rootEpoch)
    throw new Error("native presentation correlation is not staged");
  const reservation = barriers.reserveOwned(transaction.targetFrameId, rootEpoch);
  try {
    if (correlations.consume(transaction.targetFrameId) !== rootEpoch)
      throw new Error("native presentation correlation changed during reservation");
    return Object.freeze({
      receipt: nativeSuppressedWriteReceipt(transaction, session.snapshot),
      reservation,
    });
  } catch (cause: unknown) {
    reservation.cancel(cause);
    correlations.cancel({ frame: transaction.targetFrameId, rootEpoch });
    throw cause;
  }
}

export async function nativeOutputWrite(
  bytes: Uint8Array,
  watermark: NativeOutputWatermarkInput | undefined,
  session: TerminalSession,
  sequence: number,
  setSequence: (sequence: number) => void,
  barriers: NativeOutputBarrierQueue,
  admission?: () => string,
): Promise<NodeHostWriteReceipt> {
  const normalizedWatermark =
    watermark === undefined ? undefined : normalizeNativeOutputWatermark(watermark);
  const targetFrameId = `native-${sequence}`;
  let receipt: SessionOutputReceipt;
  const routeGeneration = admission?.() ?? session.snapshot.routeGeneration;
  try {
    receipt = await session.send({
      transactionId: targetFrameId,
      targetFrameId,
      bytes,
      routeGeneration,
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
