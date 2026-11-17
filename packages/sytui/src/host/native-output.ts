import { observeRejection } from "../runtime/promise-observation.ts";
import type { TerminalTransaction } from "../spec/index.ts";

import type { SessionOutputReceipt, TerminalSessionSnapshot } from "./session.ts";
import { NodeTerminalHostError, type NodeHostWriteReceipt } from "./host-node-contracts.ts";

interface NativeOutputBarrier {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly rootEpoch: string;
  readonly waitForOutput: boolean;
  expected: NativeOutputWatermark | null;
  waiter: NativeOutputWaiter | null;
}

/** Identifies an applied native frame; physical chunk receipts use host-local frame IDs. */
export interface NativeOutputWatermark {
  readonly transaction: string;
  readonly frame: string;
  readonly rootEpoch: string;
}

/** Public frame correlation staged before its native transaction is admitted. */
export interface NativeOutputCorrelation {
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

export interface OwnedNativeOutputReservation {
  readonly completion: Promise<void>;
  readonly bind: (watermark: NativeOutputWatermarkInput) => void;
  readonly assert: (watermark: NativeOutputWatermarkInput) => void;
  readonly complete: (watermark: NativeOutputWatermarkInput) => void;
  readonly cancel: (cause: unknown) => void;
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
const MAX_NATIVE_OUTPUT_BARRIERS = 256;
const MAX_NATIVE_OUTPUT_PENDING = 256;
const MAX_NATIVE_OUTPUT_CANCELLATIONS = 256;

/** Correlates suppressed TypeScript frames with accepted native output. */
export class NativeOutputBarrierQueue {
  #suppressedWrites = 0;
  #outputSequence = 0;
  #reservationSequence = 0;
  #ready = true;
  #rejection: NativeOutputRejection | null = null;
  readonly #barriers: NativeOutputBarrier[] = [];
  readonly #owned = new Set<OwnedNativeOutputReservation>();
  readonly #completions = new Set<string>();
  readonly #cancelledTransactions = new Map<string, unknown>();
  readonly #acceptedWatermarks = new Set<string>();
  readonly #pendingWatermarks = new Map<string, NativeOutputWatermark>();

  reserveOwned(frame: string, rootEpoch: string): OwnedNativeOutputReservation {
    assertNonEmptyNativeOutputField(frame, "frame");
    assertNonEmptyNativeOutputField(rootEpoch, "root epoch");
    if (this.#rejection !== null) throw this.#rejection.cause;
    if (this.#owned.size + this.#barriers.length >= MAX_NATIVE_OUTPUT_BARRIERS)
      throw new Error("native owned output barrier queue is full");
    const waiter = createNativeOutputWaiter();
    observeRejection(waiter.promise);
    let expected: NativeOutputWatermark | null = null;
    let active = true;
    const assert = (input: NativeOutputWatermarkInput): void => {
      const value = normalizeNativeOutputWatermark(input);
      if (
        !active ||
        expected === null ||
        nativeOutputWatermarkKey(value) !== nativeOutputWatermarkKey(expected)
      )
        throw new Error("native presentation output has no exact live reservation");
    };
    const reservation: OwnedNativeOutputReservation = Object.freeze({
      completion: waiter.promise,
      bind: (input: NativeOutputWatermarkInput): void => {
        const value = normalizeNativeOutputWatermark(input);
        if (!active || expected !== null || value.frame !== frame || value.rootEpoch !== rootEpoch)
          throw new Error("native presentation reservation cannot bind this transaction");
        expected = value;
      },
      assert,
      complete: (input: NativeOutputWatermarkInput): void => {
        if (!active || expected === null) return;
        const value = normalizeNativeOutputWatermark(input);
        if (nativeOutputWatermarkKey(value) !== nativeOutputWatermarkKey(expected)) return;
        active = false;
        this.#owned.delete(reservation);
        waiter.resolve();
      },
      cancel: (cause: unknown): void => {
        if (!active) return;
        active = false;
        this.#owned.delete(reservation);
        waiter.reject(cause);
      },
    });
    this.#owned.add(reservation);
    return reservation;
  }

  /** Register a barrier for an already-known native transaction tuple. */
  register(transactionId: string, targetFrameId?: string, rootEpoch = "*"): void {
    const target =
      targetFrameId ?? `native-${Math.max(this.#reservationSequence, this.#outputSequence) + 1}`;
    const expected = normalizeNativeOutputWatermark({
      transaction: transactionId,
      frame: target,
      rootEpoch,
    });
    this.addBarrier(transactionId, target, rootEpoch, expected);
  }

  /** Register a public frame before the native transaction number is known. */
  registerPending(
    transactionId: string,
    targetFrameId: string,
    rootEpoch: string,
    waitForOutput = false,
  ): void {
    this.addBarrier(transactionId, targetFrameId, rootEpoch, null, waitForOutput);
  }

  private addBarrier(
    transactionId: string,
    targetFrameId: string,
    rootEpoch: string,
    expected: NativeOutputWatermark | null,
    forceWaitForOutput = false,
  ): void {
    assertNonEmptyNativeOutputField(transactionId, "transaction");
    assertNonEmptyNativeOutputField(targetFrameId, "frame");
    assertNonEmptyNativeOutputField(rootEpoch, "root epoch");
    if (this.#barriers.length >= MAX_NATIVE_OUTPUT_BARRIERS) {
      const error = new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "a bounded native output barrier queue",
        "native output barrier queue is full",
        "wait for native output completion before submitting another frame",
      );
      this.rejectAll(error);
      throw error;
    }
    const waitForOutput =
      forceWaitForOutput ||
      (this.#ready && (this.#suppressedWrites > 0 || this.#outputSequence > 0));
    this.#reservationSequence += 1;
    this.#barriers.push({
      transactionId,
      targetFrameId,
      rootEpoch,
      waitForOutput,
      expected,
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
    const cancellation = this.#cancelledTransactions.get(transactionId);
    if (cancellation !== undefined) return Promise.reject(cancellation);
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

  /** Bind an applied native witness to its staged public frame. */
  bind(watermark: NativeOutputWatermarkInput): void {
    const normalizedWatermark = normalizeNativeOutputWatermark(watermark);
    const barrier = this.#barriers.find(
      (candidate) =>
        candidate.expected === null &&
        candidate.targetFrameId === normalizedWatermark.frame &&
        candidate.rootEpoch === normalizedWatermark.rootEpoch,
    );
    if (barrier === undefined) return;
    barrier.expected = normalizedWatermark;
    this.drainAcceptedWatermarks();
  }

  complete(watermark: NativeOutputWatermarkInput): void {
    for (const reservation of this.#owned) reservation.complete(watermark);
    const normalizedWatermark = normalizeNativeOutputWatermark(watermark);
    const watermarkKey = nativeOutputWatermarkKey(normalizedWatermark);
    if (this.#acceptedWatermarks.has(watermarkKey) || this.#pendingWatermarks.has(watermarkKey)) {
      return;
    }
    this.#outputSequence += 1;
    const unbound = this.#barriers.find(
      (barrier) =>
        barrier.expected === null &&
        barrier.targetFrameId === normalizedWatermark.frame &&
        barrier.rootEpoch === normalizedWatermark.rootEpoch,
    );
    if (unbound !== undefined) unbound.expected = normalizedWatermark;
    if (!this.#barriers.some((barrier) => watermarkCouldCover(barrier, normalizedWatermark))) {
      return;
    }
    if (this.#pendingWatermarks.size >= MAX_NATIVE_OUTPUT_PENDING) {
      const error = new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "bounded native output watermark reordering",
        "native output watermark reorder queue is full",
        "settle native output watermarks in frame order before retrying",
      );
      this.rejectAll(error);
      return;
    }
    this.#pendingWatermarks.set(watermarkKey, normalizedWatermark);
    this.drainAcceptedWatermarks();
  }

  /** Cancel a suppressed public frame whose prepared native root was aborted. */
  cancel(targetFrameId: string, rootEpoch: string): boolean {
    let cancelled = false;
    for (let index = this.#barriers.length - 1; index >= 0; index -= 1) {
      const barrier = this.#barriers[index];
      if (
        barrier === undefined ||
        barrier.targetFrameId !== targetFrameId ||
        barrier.rootEpoch !== rootEpoch
      ) {
        continue;
      }
      this.#barriers.splice(index, 1);
      const error = nativeOutputAbortError(targetFrameId, rootEpoch);
      this.#cancelledTransactions.set(barrier.transactionId, error);
      barrier.waiter?.reject(error);
      cancelled = true;
    }
    for (const [key, watermark] of this.#pendingWatermarks) {
      if (watermark.frame === targetFrameId && watermark.rootEpoch === rootEpoch) {
        this.#pendingWatermarks.delete(key);
      }
    }
    for (const key of this.#acceptedWatermarks) {
      if (nativeOutputWatermarkMatches(key, targetFrameId, rootEpoch)) {
        this.#acceptedWatermarks.delete(key);
      }
    }
    for (const transaction of this.#completions) {
      if (this.#cancelledTransactions.has(transaction)) this.#completions.delete(transaction);
    }
    trimCancellations(this.#cancelledTransactions);
    if (cancelled) this.drainAcceptedWatermarks();
    return cancelled;
  }

  private drainAcceptedWatermarks(): void {
    while (this.#barriers.length > 0) {
      const first = this.#barriers[0];
      if (first === undefined) return;
      if (!first.waitForOutput) {
        const match = findWatermarkForBarrier(this.#pendingWatermarks, first);
        if (match !== null) {
          const key = nativeOutputWatermarkKey(match);
          this.#pendingWatermarks.delete(key);
          this.#acceptedWatermarks.add(key);
          trimCompletions(this.#acceptedWatermarks);
        }
        this.shiftAcceptedBarrier();
        continue;
      }
      const match = findWatermarkForBarrier(this.#pendingWatermarks, first);
      if (match === null) return;
      this.#pendingWatermarks.delete(nativeOutputWatermarkKey(match));
      this.#acceptedWatermarks.add(nativeOutputWatermarkKey(match));
      trimCompletions(this.#acceptedWatermarks);
      this.shiftAcceptedBarrier();
    }
    trimCompletions(this.#completions);
  }

  private shiftAcceptedBarrier(): void {
    const barrier = this.#barriers.shift();
    if (barrier === undefined) return;
    if (barrier.waitForOutput) {
      this.#completions.add(barrier.transactionId);
      barrier.waiter?.resolve();
    }
  }

  /** Remove a barrier whose suppressed write completed without native output. */
  private removeCompletedBarrier(transactionId: string): void {
    const index = this.#barriers.findIndex(
      (barrier) => barrier.transactionId === transactionId && !barrier.waitForOutput,
    );
    if (index >= 0) {
      this.#barriers.splice(index, 1);
    }
  }

  rejectAll(cause: unknown): void {
    this.#rejection ??= Object.freeze({ cause });
    for (const reservation of this.#owned) reservation.cancel(cause);
    this.#pendingWatermarks.clear();
    while (this.#barriers.length > 0) {
      const barrier = this.#barriers.shift();
      if (barrier === undefined) continue;
      barrier.waiter?.reject(cause);
    }
    this.#cancelledTransactions.clear();
  }
}

function watermarkCouldCover(
  barrier: NativeOutputBarrier,
  watermark: NativeOutputWatermark,
): boolean {
  return (
    barrier.targetFrameId === watermark.frame &&
    (barrier.rootEpoch === "*" || barrier.rootEpoch === watermark.rootEpoch) &&
    (barrier.expected === null ||
      (barrier.expected.transaction === watermark.transaction &&
        barrier.expected.frame === watermark.frame &&
        (barrier.expected.rootEpoch === "*" || barrier.expected.rootEpoch === watermark.rootEpoch)))
  );
}

function findWatermarkForBarrier(
  pending: ReadonlyMap<string, NativeOutputWatermark>,
  barrier: NativeOutputBarrier,
): NativeOutputWatermark | null {
  for (const watermark of pending.values()) {
    if (watermarkCouldCover(barrier, watermark)) return watermark;
  }
  return null;
}

function nativeOutputWatermarkKey(watermark: NativeOutputWatermark): string {
  return `${watermark.transaction}\u0000${watermark.frame}\u0000${watermark.rootEpoch}`;
}

function assertNonEmptyNativeOutputField(value: string, field: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new NodeTerminalHostError(
      "SYTUI_HOST_TRANSACTION_INVALID",
      `a non-empty native output ${field}`,
      `native output ${field} was empty`,
      "report the applied native transaction, target frame, and root epoch together",
    );
  }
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

function trimCancellations(cancellations: Map<string, unknown>): void {
  while (cancellations.size > MAX_NATIVE_OUTPUT_CANCELLATIONS) {
    const oldest = cancellations.keys().next().value;
    if (oldest === undefined) return;
    cancellations.delete(oldest);
  }
}

function nativeOutputWatermarkMatches(key: string, frame: string, rootEpoch: string): boolean {
  const fields = key.split("\u0000");
  return fields.length === 3 && fields[1] === frame && fields[2] === rootEpoch;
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

const NATIVE_OUTPUT_ABORT_ERRORS = new WeakSet<object>();

/** Whether a render failed only because its native root was aborted before presentation. */
export function isNativeOutputAbortCancellation(cause: unknown): boolean {
  for (
    let current = cause, depth = 0;
    depth < 4 && typeof current === "object" && current !== null;
    depth += 1
  ) {
    if (NATIVE_OUTPUT_ABORT_ERRORS.has(current)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export function nativeOutputAbortError(
  targetFrameId: string,
  rootEpoch: string,
): NodeTerminalHostError {
  const error = new NodeTerminalHostError(
    "SYTUI_HOST_TRANSACTION_INVALID",
    "output from a committed native root",
    `native output frame ${targetFrameId} at root epoch ${rootEpoch} was aborted`,
    "discard the aborted render and retry from the last committed root",
  );
  NATIVE_OUTPUT_ABORT_ERRORS.add(error);
  return error;
}
