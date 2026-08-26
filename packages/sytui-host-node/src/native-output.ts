import type { SessionOutputReceipt } from "./session.ts";
import { NodeTerminalHostError } from "./host-node-contracts.ts";

export function isCompleteNativeOutputReceipt(
  receipt: SessionOutputReceipt,
  targetFrameId: string,
  byteLength: number,
): boolean {
  return (
    receipt.transactionId === targetFrameId &&
    receipt.targetFrameId === targetFrameId &&
    receipt.baselineFrameId === targetFrameId &&
    receipt.outcome === "completed" &&
    receipt.acceptedByteOffset === byteLength &&
    receipt.recoveryState === "none" &&
    receipt.state === "active" &&
    receipt.writer.transactionId === targetFrameId &&
    receipt.writer.outcome === "completed" &&
    receipt.writer.acceptedByteOffset === byteLength &&
    receipt.writer.writerState === "idle" &&
    receipt.writer.error === null
  );
}

export function invalidNativeOutputReceipt(targetFrameId: string): NodeTerminalHostError {
  return new NodeTerminalHostError(
    "SYTUI_HOST_TRANSACTION_INVALID",
    "a completed native output receipt with a unique accepted baseline",
    `native output ${targetFrameId} was not fully accepted`,
    "close the failed route and create a fresh terminal host",
  );
}
