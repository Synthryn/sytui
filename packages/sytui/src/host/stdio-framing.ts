import type {
  InputArrivalRange,
  NodeHostClock,
  NodeTerminalHandleReadResult,
} from "./host-node-contracts.ts";
import {
  admittedInput,
  mergeAdmittedInputs,
  inputArrivalRange,
  inputRemainderByteLengthWithOverflow,
  isInputRemainderEmpty,
  toInputRemainder,
  toInputRemainderValue,
  MAX_QUEUED_INPUT_BYTES,
  type InputRemainder,
  type QueuedInput,
  type QueuedRead,
} from "./stdio-utils.ts";
import type { StdioHandleState } from "./stdio-lifecycle.ts";

// Reads waiting for a busy app: keys, pointer reports and resizes each arrive as their own read,
// and a slow frame can let hundreds pile up. The byte bound is the memory bound; this one only
// stops a flood of empty-handed reads.
const MAX_QUEUED_READS = 16_384;
// Below the native admission bound even at one event per byte.
const MAX_MERGED_READ_BYTES = 4_096;
const INPUT_QUEUE_OVERFLOW_REASON = "stdio input queue capacity exceeded";

type PendingRead = (result: NodeTerminalHandleReadResult) => void;

/** Frames input chunks and terminal events into bounded, ordered reads. */
export class StdioInputFraming {
  readonly #queuedReads: QueuedRead[] = [];
  readonly #pendingReads: PendingRead[] = [];
  #eof = false;
  #queueFailure: string | null = null;
  #queuedLosslessReads = 0;
  #queuedResizeIndex = -1;
  #queuedInputBytes = 0;
  #resizeGeneration = 0;
  #nextSequenceStartArrival = 1n;
  readonly #clock: NodeHostClock | undefined;

  constructor(clock?: NodeHostClock) {
    this.#clock = clock;
  }

  get eof(): boolean {
    return this.#eof;
  }

  get queueFailure(): string | null {
    return this.#queueFailure;
  }

  get inputArrivalWatermark(): bigint {
    return this.#nextSequenceStartArrival - 1n;
  }

  /** Preserve a pre-open stream failure without resolving or clearing reads. */
  recordFailure(reason: string): void {
    this.#queueFailure ??= reason;
  }

  read(state: StdioHandleState): Promise<NodeTerminalHandleReadResult> {
    if (this.#queueFailure !== null) {
      return Promise.resolve({ outcome: "unavailable", reason: this.#queueFailure });
    }
    if (state !== "open") {
      return Promise.resolve({ outcome: "unavailable", reason: "stdio terminal handle is closed" });
    }
    const queued = this.#queuedReads.shift();
    if (queued !== undefined) {
      if (this.#queuedResizeIndex >= 0) this.#queuedResizeIndex -= 1;
      if (queued.outcome === "resize") this.#queuedResizeIndex = -1;
      if (queued.outcome !== "resize") this.#queuedLosslessReads -= 1;
      if (queued.outcome !== "input") return Promise.resolve(queued);
      this.#queuedInputBytes -= queued.retainedBytes;
      if (!isInputRemainderEmpty(queued.remainder)) {
        const continuation = admittedInput(
          queued.remainder,
          queued.remainderArrivalRanges,
          queued.retainedBytes - queued.input.byteLength,
        );
        if (continuation !== null) {
          this.#queuedReads.unshift(continuation);
          this.#queuedInputBytes += continuation.retainedBytes;
          this.#queuedLosslessReads += 1;
          if (this.#queuedResizeIndex >= 0) this.#queuedResizeIndex += 1;
        }
      }
      return Promise.resolve({ outcome: "input", input: this.#withQueuedInput(queued) });
    }
    if (this.#eof) return Promise.resolve({ outcome: "eof" });
    return new Promise<NodeTerminalHandleReadResult>((resolve) => {
      this.#pendingReads.push(resolve);
    });
  }

  /**
   * Chunks that queued while the caller was busy (a frame in flight) are one read: a wheel or
   * key burst then costs one admission and one frame, as if the terminal had delivered it whole.
   */
  #withQueuedInput(first: QueuedInput): Uint8Array {
    if (!isInputRemainderEmpty(first.remainder)) return first.input;
    const inputs = [first.input];
    let bytes = first.input.byteLength;
    for (
      let next = this.#queuedReads[0];
      next?.outcome === "input" &&
      isInputRemainderEmpty(next.remainder) &&
      bytes + next.input.byteLength <= MAX_MERGED_READ_BYTES;
      next = this.#queuedReads[0]
    ) {
      this.#queuedReads.shift();
      if (this.#queuedResizeIndex >= 0) this.#queuedResizeIndex -= 1;
      this.#queuedLosslessReads -= 1;
      this.#queuedInputBytes -= next.retainedBytes;
      inputs.push(next.input);
      bytes += next.input.byteLength;
    }
    return inputs.length === 1 ? first.input : mergeAdmittedInputs(inputs);
  }

  enqueue(result: NodeTerminalHandleReadResult, state: StdioHandleState): void {
    if (this.#queueFailure !== null || state === "closing" || state === "closed") return;
    if (this.#eof && result.outcome !== "eof") return;
    if (result.outcome === "eof") this.#eof = true;
    if (result.outcome === "input") {
      this.#enqueueInput(
        toInputRemainder(result.input),
        state,
        this.#takeSequenceStartArrival(),
        this.#arrivalTime(),
      );
      return;
    }
    if (result.outcome === "resize") {
      this.#enqueueResize(result);
      return;
    }
    const normalized = Object.freeze(result);
    const pending = this.#pendingReads.shift();
    if (pending !== undefined) {
      pending(normalized);
      return;
    }
    if (this.#queuedLosslessReads >= MAX_QUEUED_READS) {
      this.#queuedReads.length = 0;
      this.#queuedInputBytes = this.#queuedLosslessReads = 0;
      this.#queuedResizeIndex = -1;
      this.#queueFailure = INPUT_QUEUE_OVERFLOW_REASON;
      return;
    }
    this.#queuedReads.push(normalized);
    this.#queuedLosslessReads += 1;
  }

  acceptChunk(value: unknown, state: StdioHandleState): void {
    const sequenceStartArrival = this.#takeSequenceStartArrival();
    const arrivedAtMs = this.#arrivalTime();
    const input = toInputRemainderValue(value);
    if (input === null) {
      this.enqueue({ outcome: "unavailable", reason: "stdio input was not bytes or text" }, state);
      return;
    }
    this.#enqueueInput(input, state, sequenceStartArrival, arrivedAtMs);
  }

  noteResize(): void {
    if (this.#resizeGeneration >= 0) this.#resizeGeneration += 1;
  }

  consumeStartupResizeEvidence(state: StdioHandleState): void {
    if (state !== "open" || this.#resizeGeneration < 0) return;
    this.#resizeGeneration = -this.#resizeGeneration - 1;
    const queued = this.#queuedReads[this.#queuedResizeIndex];
    if (queued?.outcome !== "resize") return;
    this.#queuedReads.splice(this.#queuedResizeIndex, 1);
    this.#queuedResizeIndex = -1;
  }

  /** Resolve waiters and discard buffered events after a terminal closes. */
  close(): void {
    this.resolvePending({ outcome: "unavailable", reason: "stdio terminal handle is closed" });
    this.#queuedReads.length = 0;
    this.#queuedInputBytes = this.#queuedLosslessReads = 0;
    this.#queuedResizeIndex = -1;
  }

  resolvePending(result: NodeTerminalHandleReadResult): void {
    while (this.#pendingReads.length > 0) {
      this.#pendingReads.shift()?.(result);
    }
  }

  fail(reason: string): void {
    if (this.#queueFailure !== null || this.#eof) return;
    this.#queueFailure = reason;
    this.#queuedReads.length = 0;
    this.resolvePending({ outcome: "unavailable", reason });
    this.#queuedInputBytes = this.#queuedLosslessReads = 0;
    this.#queuedResizeIndex = -1;
  }

  #enqueueQueuedInput(input: QueuedInput): void {
    if (
      this.#queuedLosslessReads >= MAX_QUEUED_READS ||
      this.#queuedInputBytes + input.retainedBytes > MAX_QUEUED_INPUT_BYTES
    ) {
      this.fail(INPUT_QUEUE_OVERFLOW_REASON);
      return;
    }
    this.#queuedReads.push(input);
    this.#queuedInputBytes += input.retainedBytes;
    this.#queuedLosslessReads += 1;
  }

  #enqueueInput(
    input: InputRemainder,
    state: StdioHandleState,
    sequenceStartArrival: bigint,
    arrivedAtMs: number | undefined,
  ): void {
    if (this.#queueFailure !== null || state === "closing" || state === "closed" || this.#eof) {
      return;
    }
    const retainedBytes = inputRemainderByteLengthWithOverflow(input, MAX_QUEUED_INPUT_BYTES);
    if (retainedBytes > MAX_QUEUED_INPUT_BYTES) {
      this.fail(INPUT_QUEUE_OVERFLOW_REASON);
      return;
    }
    const arrivalRanges: readonly InputArrivalRange[] = inputArrivalRange(
      retainedBytes,
      sequenceStartArrival,
      arrivedAtMs,
    );
    const admitted = admittedInput(input, arrivalRanges, retainedBytes);
    if (admitted === null) return;
    const pending = this.#pendingReads.shift();
    if (pending !== undefined) {
      pending(Object.freeze({ outcome: "input", input: admitted.input }));
      if (!isInputRemainderEmpty(admitted.remainder)) {
        const continuation = admittedInput(
          admitted.remainder,
          admitted.remainderArrivalRanges,
          admitted.retainedBytes - admitted.input.byteLength,
        );
        if (continuation !== null) this.#enqueueQueuedInput(continuation);
      }
      return;
    }
    this.#enqueueQueuedInput(admitted);
  }

  /**
   * Bytes that queue while the app is busy are read together later; the Escape window still runs
   * from when each chunk arrived. A failing clock leaves the read time to stand in, and the host
   * reports the clock on its own read.
   */
  #arrivalTime(): number | undefined {
    if (this.#clock === undefined) return undefined;
    try {
      const now = this.#clock.now();
      return Number.isFinite(now) ? now : undefined;
    } catch {
      return undefined;
    }
  }

  #takeSequenceStartArrival(): bigint {
    const sequenceStartArrival = this.#nextSequenceStartArrival;
    this.#nextSequenceStartArrival += 1n;
    return sequenceStartArrival;
  }

  #enqueueResize(
    result: Extract<NodeTerminalHandleReadResult, { readonly outcome: "resize" }>,
  ): void {
    const normalized = Object.freeze(result);
    if (this.#queuedResizeIndex >= 0) {
      this.#queuedReads[this.#queuedResizeIndex] = normalized;
      return;
    }
    const pending = this.#pendingReads.shift();
    if (pending !== undefined) {
      pending(normalized);
      return;
    }
    this.#queuedResizeIndex = this.#queuedReads.length;
    this.#queuedReads.push(normalized);
  }
}
