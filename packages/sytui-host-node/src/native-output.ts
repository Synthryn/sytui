import type { TerminalTransaction } from "@sytui/spec";

import type { SessionOutputReceipt, TerminalSessionSnapshot } from "./session.ts";
import { NodeTerminalHostError, type NodeHostWriteReceipt } from "./host-node-contracts.ts";

interface NativeOutputBarrier {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly rootEpoch: string | null;
  readonly waitForOutput: boolean;
  waiter: NativeOutputWaiter | null;
}

/** Identifies an applied native frame; physical chunk receipts use host-local frame IDs. */
export interface NativeOutputWatermark {
  readonly transaction: string;
  readonly frame: string;
  readonly rootEpoch: string;
}

export type NativeOutputWatermarkInput =
  | NativeOutputWatermark
  | Readonly<{
      readonly transactionId: string;
      readonly targetFrameId: string;
      readonly rootEpoch: string;
    }>
  | Readonly<{
      readonly transaction: string;
      readonly frameId: string;
      readonly rootEpoch: string;
    }>;

interface NativeOutputWaiter {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (cause: unknown) => void;
}

interface NativeOutputRejection {
  readonly cause: unknown;
}

const MAX_NATIVE_OUTPUT_COMPLETIONS = 256;

/** Correlates suppressed TypeScript frames with accepted native output. */
export class NativeOutputBarrierQueue {
  #suppressedWrites = 0;
  #outputSequence = 0;
  #reservationSequence = 0;
  #ready = true;
  #rejection: NativeOutputRejection | null = null;
  readonly #barriers: NativeOutputBarrier[] = [];
  readonly #completions = new Set<string>();
  readonly #watermarkKeys = new Set<string>();

  register(transactionId: string, targetFrameId?: string, rootEpoch: string | null = null): void {
    const waitForOutput = this.#ready && (this.#suppressedWrites > 0 || this.#outputSequence > 0);
    this.#reservationSequence = Math.max(this.#reservationSequence, this.#outputSequence) + 1;
    this.#barriers.push({
      transactionId,
      targetFrameId: targetFrameId ?? `native-${this.#reservationSequence}`,
      rootEpoch,
      waitForOutput,
      waiter: null,
    });
    this.#suppressedWrites += 1;
  }

  /** Mark the native writer ready after its initial reconciliation has drained. */
  markReady(): void {
    this.#ready = true;
  }

  /** Defer barriers while a public native bridge is still starting. */
  deferUntilReady(): void {
    this.#ready = false;
  }

  wait(transactionId: string): Promise<void> {
    if (this.#completions.delete(transactionId)) return Promise.resolve();
    if (this.#rejection !== null) return Promise.reject(this.#rejection.cause);
    const barrier = this.#barriers.find((candidate) => candidate.transactionId === transactionId);
    if (barrier === undefined) return Promise.resolve();
    if (!barrier.waitForOutput) {
      this.removeCompletedBarrier(transactionId);
      return Promise.resolve();
    }
    const existing = barrier.waiter;
    if (existing !== null) return existing.promise;
    const waiter = createNativeOutputWaiter();
    barrier.waiter = waiter;
    return waiter.promise;
  }

  complete(watermark: NativeOutputWatermarkInput): void {
    const normalizedWatermark = normalizeNativeOutputWatermark(watermark);
    const watermarkKey = `${normalizedWatermark.transaction}\u0000${normalizedWatermark.frame}\u0000${normalizedWatermark.rootEpoch}`;
    if (this.#watermarkKeys.has(watermarkKey)) return;
    this.#watermarkKeys.add(watermarkKey);
    trimCompletions(this.#watermarkKeys);
    this.#outputSequence += 1;
    let coveredCount = 0;
    for (const barrier of this.#barriers) {
      if (!barrier.waitForOutput) {
        coveredCount += 1;
        continue;
      }
      if (!barrierIsCovered(barrier, normalizedWatermark)) break;
      coveredCount += 1;
    }
    if (coveredCount === 0) return;
    for (let index = 0; index < coveredCount; index += 1) {
      const barrier = this.#barriers.shift();
      if (barrier === undefined) continue;
      this.#completions.add(barrier.transactionId);
      barrier.waiter?.resolve();
    }
    trimCompletions(this.#completions);
  }

  /** Remove a barrier whose suppressed write completed without native output. */
  private removeCompletedBarrier(transactionId: string): void {
    const index = this.#barriers.findIndex(
      (barrier) => barrier.transactionId === transactionId && !barrier.waitForOutput,
    );
    if (index >= 0) this.#barriers.splice(index, 1);
  }

  rejectAll(cause: unknown): void {
    this.#rejection ??= Object.freeze({ cause });
    while (this.#barriers.length > 0) {
      const barrier = this.#barriers.shift();
      if (barrier === undefined) continue;
      barrier.waiter?.reject(cause);
    }
  }
}

function barrierIsCovered(barrier: NativeOutputBarrier, watermark: NativeOutputWatermark): boolean {
  return (
    barrier.transactionId === watermark.transaction &&
    barrier.targetFrameId === watermark.frame &&
    (barrier.rootEpoch === null || barrier.rootEpoch === watermark.rootEpoch)
  );
}

export function normalizeNativeOutputWatermark(
  value: NativeOutputWatermarkInput,
): NativeOutputWatermark {
  if (!isRecord(value)) {
    throw invalidNativeOutputWatermark();
  }
  const transaction =
    optionalString(value, "transaction") ?? optionalString(value, "transactionId");
  const frame =
    optionalString(value, "frame") ??
    optionalString(value, "frameId") ??
    optionalString(value, "targetFrameId");
  const rootEpoch = optionalString(value, "rootEpoch") ?? optionalString(value, "root_epoch");
  if (
    typeof transaction !== "string" ||
    transaction.length === 0 ||
    typeof frame !== "string" ||
    frame.length === 0 ||
    typeof rootEpoch !== "string" ||
    rootEpoch.length === 0
  ) {
    throw invalidNativeOutputWatermark();
  }
  return Object.freeze({ transaction, frame, rootEpoch });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function optionalString(
  value: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  const candidate = value[name];
  return typeof candidate === "string" ? candidate : undefined;
}

function trimCompletions(completions: Set<string>): void {
  while (completions.size > MAX_NATIVE_OUTPUT_COMPLETIONS) {
    const oldest = completions.values().next().value;
    if (oldest === undefined) return;
    completions.delete(oldest);
  }
}

function invalidNativeOutputWatermark(): NodeTerminalHostError {
  return new NodeTerminalHostError(
    "SYTUI_HOST_TRANSACTION_INVALID",
    "a native output watermark with transaction, frame, and root epoch",
    "native output completion carried an incomplete watermark",
    "report the applied native transaction, target frame, and root epoch together",
  );
}

function createNativeOutputWaiter(): NativeOutputWaiter {
  let resolvePromise: (() => void) | undefined;
  let rejectPromise: ((cause: unknown) => void) | undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  if (resolvePromise === undefined || rejectPromise === undefined) {
    throw new Error("native output waiter callbacks unavailable");
  }
  return Object.freeze({ promise, reject: rejectPromise, resolve: resolvePromise });
}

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

export function nativeSuppressedWriteReceipt(
  transaction: TerminalTransaction,
  snapshot: TerminalSessionSnapshot,
): NodeHostWriteReceipt {
  const writer = snapshot.writer;
  const session = Object.freeze({
    transactionId: transaction.transactionId,
    targetFrameId: transaction.targetFrameId,
    outcome: "completed" as const,
    acceptedByteOffset: 0,
    baselineFrameId: snapshot.baselineFrameId,
    recoveryState: snapshot.recoveryState,
    state: snapshot.state,
    writer: Object.freeze({
      transactionId: transaction.transactionId,
      outcome: "completed" as const,
      acceptedByteOffset: 0,
      writerState: writer.state,
      error: null,
    }),
  });
  return Object.freeze({ probeError: null, probeReadiness: "not-requested" as const, session });
}

export function invalidNativeOutputReceipt(targetFrameId: string): NodeTerminalHostError {
  return new NodeTerminalHostError(
    "SYTUI_HOST_TRANSACTION_INVALID",
    "a completed native output receipt with a unique accepted baseline",
    `native output ${targetFrameId} was not fully accepted`,
    "close the failed route and create a fresh terminal host",
  );
}

export function nativeOutputCloseError(): NodeTerminalHostError {
  return new NodeTerminalHostError(
    "SYTUI_HOST_INVALID_STATE",
    "a native frame that can still be accepted",
    "host close interrupted native frame output",
    "discard the frame and create a fresh terminal host",
  );
}
