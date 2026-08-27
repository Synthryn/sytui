import type { SessionOutputReceipt } from "./session.ts";
import { NodeTerminalHostError } from "./host-node-contracts.ts";

interface NativeOutputBarrier {
  readonly transactionId: string;
  readonly waitForOutput: boolean;
  waiter: NativeOutputWaiter | null;
}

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
  #ready = true;
  #rejection: NativeOutputRejection | null = null;
  readonly #barriers: NativeOutputBarrier[] = [];
  readonly #completions = new Set<string>();

  register(transactionId: string): void {
    this.#barriers.push({
      transactionId,
      waitForOutput: this.#ready && (this.#suppressedWrites > 0 || this.#outputSequence > 0),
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
    if (!barrier.waitForOutput) return Promise.resolve();
    const existing = barrier.waiter;
    if (existing !== null) return existing.promise;
    const waiter = createNativeOutputWaiter();
    barrier.waiter = waiter;
    return waiter.promise;
  }

  complete(): void {
    this.#outputSequence += 1;
    while (this.#barriers.length > 0) {
      const barrier = this.#barriers.shift();
      if (barrier === undefined) continue;
      this.#completions.add(barrier.transactionId);
      barrier.waiter?.resolve();
    }
    while (this.#completions.size > MAX_NATIVE_OUTPUT_COMPLETIONS) {
      const oldest = this.#completions.values().next().value;
      if (oldest === undefined) return;
      this.#completions.delete(oldest);
    }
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
