import type {
  InputArrivalRange,
  NodeHostClock,
  NodeTerminalHandleReadResult,
} from "./host-node-contracts.ts";
import {
  inputRemainderByteLengthWithOverflow,
  isInputRemainderEmpty,
  takeInputBytes,
  toInputRemainder,
  type InputRemainder,
} from "./input-remainder.ts";
import {
  admittedInput,
  mergeAdmittedInputs,
  inputArrivalRange,
  inputArrivalRanges,
  toInputRemainderValue,
  MAX_INPUT_CHUNK_BYTES,
  MAX_QUEUED_INPUT_BYTES,
  type QueuedInput,
  type QueuedRead,
} from "./stdio-utils.ts";
import { InputIntake } from "./input-intake.ts";
import { InputSilence } from "./input-silence.ts";
import { InterruptOvertaking } from "./interrupt-overtake.ts";
import type { StdioHandleState } from "./stdio-lifecycle.ts";
import { isLoneInterrupt, mayInterrupt } from "./interrupt-key.ts";

// Reads waiting for a busy app: keys, pointer reports and resizes each arrive as their own read,
// and a slow frame can let hundreds pile up. The byte bound is the memory bound; this one only
// stops a flood of empty-handed reads.
const MAX_QUEUED_READS = 16_384;
/**
 * From this share of either bound on, the input is not read; below the second one it is again. Both
 * are high: a Ctrl+C that is not read yet cannot hurry the app.
 */
const HOLD_INPUT_AT = 0.95;
const READ_INPUT_AT = 0.85;
// Below the native admission bound even at one event per byte. Counts only bytes that can hold
// events: a run of text is one event however long, and a paste is one once it ends.
const MAX_MERGED_READ_BYTES = 4_096;
const MIN_MERGED_READ_BYTES = 64;
/**
 * The longest one read may keep the app busy: queued input is split so that frames show between, and
 * a Ctrl+C that is overdue does not wait for the end of a long one.
 */
const READ_HANDLING_BUDGET_MS = 100;
/** So often an app whose input is held still shows a frame: the held input may never end. */
const HELD_FRAME_MS = 250;
const ESCAPE = 0x1b;
const PASTE_START = Buffer.from("\u001b[200~");
const PASTE_END = Buffer.from("\u001b[201~");
const INPUT_QUEUE_OVERFLOW_REASON = "stdio input queue capacity exceeded";

type PendingRead = (result: NodeTerminalHandleReadResult) => void;

/** Text alone: no control byte, so the parser makes one event of it, joined with the text beside it. */
function isPlainText(input: Uint8Array): boolean {
  return input.every((byte) => byte >= 0x20 && byte !== 0x7f);
}

/** Whether `input` ends in the beginning of a paste's end marker, whose rest is the next chunk. */
function endsInSplitMarker(input: Buffer): boolean {
  const from = input.lastIndexOf(ESCAPE);
  return from >= 0 && PASTE_END.subarray(0, input.byteLength - from).equals(input.subarray(from));
}

/**
 * How many bytes of `input` can hold events, and whether it ends inside a bracketed paste, given
 * whether it starts in one. A start marker split between two chunks goes unseen: that only costs
 * the paste its larger reads.
 */
function weighInput(
  input: Uint8Array,
  startsInPaste: boolean,
): { readonly eventBytes: number; readonly pasting: boolean } {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  let eventBytes = 0;
  let pasting = startsInPaste;
  for (let from = 0; ;) {
    const marker = bytes.indexOf(pasting ? PASTE_END : PASTE_START, from);
    if (!pasting) {
      const typed = bytes.subarray(from, marker < 0 ? bytes.byteLength : marker);
      if (!isPlainText(typed)) eventBytes += typed.byteLength;
    }
    if (marker < 0) return { eventBytes, pasting: pasting && !endsInSplitMarker(bytes) };
    from = marker + PASTE_START.byteLength;
    pasting = !pasting;
  }
}

/** How much input waits to be read, never what it is. */
export interface StdioWaitingInput {
  readonly bytes: number;
  /** Host clock time the oldest of it arrived; null when none waits. */
  readonly since: number | null;
  /** The stream is stopped until the app catches up: the terminal may hold more. */
  readonly held: boolean;
}

/** Frames input chunks and terminal events into bounded, ordered reads. */
export class StdioInputFraming {
  readonly #queuedReads: QueuedRead[] = [];
  readonly #pendingReads: PendingRead[] = [];
  #eof = false;
  #queueFailure: string | null = null;
  #queuedLosslessReads = 0;
  #queuedResizeIndex = -1;
  #queuedInputBytes = 0;
  #startupResizeConsumed = false;
  #nextSequenceStartArrival = 1n;
  readonly #clock: NodeHostClock | undefined;
  readonly #holdInput: ((hold: boolean) => void) | undefined;
  #inputHeld = false;
  readonly #silence = new InputSilence(
    () => this.#arrivalTime(),
    () => this.#inputHeld,
  );
  #mergeLimit = MAX_MERGED_READ_BYTES;
  /** The read the app is handling: since when, and its bytes that can hold events. */
  #handling: { readonly since: number; readonly bytes: number } | null = null;
  readonly #overtaking = new InterruptOvertaking();
  readonly #intake = new InputIntake();
  /** The read that waits until the intake is done. */
  #takingIn: PendingRead | null = null;
  /** When the app got its last input. */
  #handedOutAt: number | undefined;
  /** When the last frame was done. */
  #drawnAt: number | undefined;
  /** Older input still waits behind a Ctrl+C that was handed out. */
  #overtaken = false;

  /** `holdInput` stops and restarts the stream: a busy app must not take in more than it can keep. */
  constructor(clock?: NodeHostClock, holdInput?: (hold: boolean) => void) {
    this.#clock = clock;
    this.#holdInput = holdInput;
  }

  get eof(): boolean {
    return this.#eof;
  }

  get hasQueuedInput(): boolean {
    return this.#queuedReads.some((read) => read.outcome === "input");
  }

  /**
   * Whether a chunk that waits looks as if it held a Ctrl+C. One inside a paste counts too: this
   * only says that the app should catch up, not that the key was pressed. So does input that is
   * held, as nobody knows what the terminal still has, except when a frame is due.
   */
  get interruptWaiting(): boolean {
    if (this.#inputHeld && !this.#frameDue()) return true;
    return this.#queuedReads.some((read) => read.outcome === "input" && mayInterrupt(read.input));
  }

  #frameDue(): boolean {
    const now = this.#arrivalTime();
    return now !== undefined && this.#drawnAt !== undefined && now - this.#drawnAt >= HELD_FRAME_MS;
  }

  waiting(): StdioWaitingInput {
    const oldest = this.#queuedReads.find((read) => read.outcome === "input");
    const since =
      oldest === undefined ? undefined : inputArrivalRanges(oldest.input)[0]?.arrivedAtMs;
    return { bytes: this.#queuedInputBytes, since: since ?? null, held: this.#inputHeld };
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

  /**
   * `read` once a busy app took in what the terminal still has, or null if there is nothing more.
   * A close ends it like any read that waits, or the host would take it for one that is stuck.
   */
  takeInBefore(
    read: () => Promise<NodeTerminalHandleReadResult>,
  ): Promise<NodeTerminalHandleReadResult> | null {
    if (this.#queuedReads.length === 0 || !this.#intake.due) return null;
    // This time is not the app's.
    this.#fitMergeLimit();
    const now = this.#arrivalTime();
    const since = this.#handedOutAt;
    const busyMs = now === undefined || since === undefined ? 0 : now - since;
    const closed = new Promise<NodeTerminalHandleReadResult>((resolve) => {
      this.#takingIn = resolve;
    });
    const ending = this.#takingIn;
    const takenIn = this.#intake.run(busyMs).then(() => {
      if (this.#takingIn !== ending) return closed;
      this.#takingIn = null;
      return read();
    });
    return Promise.race([closed, takenIn]);
  }

  read(state: StdioHandleState): Promise<NodeTerminalHandleReadResult> {
    if (this.#queueFailure !== null) {
      return Promise.resolve({ outcome: "unavailable", reason: this.#queueFailure });
    }
    if (state !== "open") {
      return Promise.resolve({ outcome: "unavailable", reason: "stdio terminal handle is closed" });
    }
    this.#fitMergeLimit();
    this.#letInterruptOvertake();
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
      const { input, eventBytes } = this.#withQueuedInput(queued);
      if (this.#inputHeld && !this.#isFilledTo(READ_INPUT_AT)) {
        this.#inputHeld = false;
        this.#holdInput?.(false);
      }
      this.#overtaking.handedOut(input);
      const since = this.#arrivalTime();
      this.#handedOutAt = since;
      // The time that text takes says nothing about the events beside it.
      if (since !== undefined && eventBytes === input.byteLength) {
        this.#handling = { since, bytes: eventBytes };
      }
      return Promise.resolve({ outcome: "input", input });
    }
    this.#overtaken = false;
    if (this.#eof) return Promise.resolve({ outcome: "eof" });
    this.#silence.rest();
    return new Promise<NodeTerminalHandleReadResult>((resolve) => {
      this.#pendingReads.push(resolve);
    });
  }

  #letInterruptOvertake(): void {
    const now = this.#queuedReads.length === 0 ? undefined : this.#arrivalTime();
    const overtaking = now === undefined ? null : this.#overtaking.overtake(this.#queuedReads, now);
    if (overtaking === null) return;
    this.#overtaken = true;
    this.#queuedReads.splice(0, overtaking.replaced, ...overtaking.reads);
    this.#queuedResizeIndex = this.#queuedReads.findIndex((read) => read.outcome === "resize");
    this.#queuedLosslessReads = this.#queuedReads.length - (this.#queuedResizeIndex < 0 ? 0 : 1);
    this.#queuedInputBytes = this.#queuedReads.reduce(
      (bytes, read) => bytes + (read.outcome === "input" ? read.retainedBytes : 0),
      0,
    );
  }

  /** A frame is done: the read handed out ahead of it is only handled from now on. */
  frameDrawn(): void {
    const now = this.#arrivalTime();
    this.#drawnAt = now;
    if (this.#handling !== null && now !== undefined) {
      this.#handling = { ...this.#handling, since: now };
    }
  }

  /**
   * The app asks for the next read once it handled the last one, before the frame that shows it:
   * a read that took too long makes the next one smaller, a quick one lets it grow back.
   */
  #fitMergeLimit(): void {
    const handled = this.#handling;
    this.#handling = null;
    const now = handled === null ? undefined : this.#arrivalTime();
    if (handled === null || handled.bytes === 0 || now === undefined) return;
    const elapsed = now - handled.since;
    const limit =
      elapsed > READ_HANDLING_BUDGET_MS
        ? Math.floor((handled.bytes * READ_HANDLING_BUDGET_MS) / elapsed)
        : this.#mergeLimit * 2;
    this.#mergeLimit = Math.min(MAX_MERGED_READ_BYTES, Math.max(MIN_MERGED_READ_BYTES, limit));
  }

  /**
   * Chunks that queued while the caller was busy (a frame in flight) are one read: a wheel or
   * key burst then costs one admission and one frame, as if the terminal had delivered it whole.
   * Text does not count against the merge limit, or a long paste would cost a read per chunk.
   */
  #withQueuedInput(first: QueuedInput): {
    readonly input: Uint8Array;
    readonly eventBytes: number;
  } {
    let { eventBytes, pasting } = weighInput(first.input, this.#overtaking.pasting);
    const inputs = [first.input];
    let bytes = first.input.byteLength;
    // The parser gives up a paste that never ends for a Ctrl+C, if that comes on its own.
    if (pasting && isLoneInterrupt(first.input)) return { input: first.input, eventBytes };
    while (isInputRemainderEmpty(first.remainder)) {
      const next = this.#queuedReads[0];
      if (next?.outcome !== "input" || !isInputRemainderEmpty(next.remainder)) break;
      if (bytes + next.input.byteLength > MAX_INPUT_CHUNK_BYTES) break;
      if (pasting && isLoneInterrupt(next.input)) break;
      const weighed = weighInput(next.input, pasting);
      if (weighed.eventBytes > 0 && eventBytes + weighed.eventBytes > this.#mergeLimit) break;
      this.#queuedReads.shift();
      if (this.#queuedResizeIndex >= 0) this.#queuedResizeIndex -= 1;
      this.#queuedLosslessReads -= 1;
      this.#queuedInputBytes -= next.retainedBytes;
      eventBytes += weighed.eventBytes;
      pasting = weighed.pasting;
      inputs.push(next.input);
      bytes += next.input.byteLength;
    }
    return { input: inputs.length === 1 ? first.input : mergeAdmittedInputs(inputs), eventBytes };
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
      this.#clearQueue();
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

  consumeStartupResizeEvidence(state: StdioHandleState): void {
    if (state !== "open" || this.#startupResizeConsumed) return;
    this.#startupResizeConsumed = true;
    const queued = this.#queuedReads[this.#queuedResizeIndex];
    if (queued?.outcome !== "resize") return;
    this.#queuedReads.splice(this.#queuedResizeIndex, 1);
    this.#queuedResizeIndex = -1;
  }

  /** Take back what no read has had yet. What a Ctrl+C overtook was given up with it. */
  takeQueuedInput(): readonly Uint8Array[] {
    const reads = this.#overtaken ? [] : this.#queuedReads;
    const inputs = reads.flatMap((read) =>
      read.outcome === "input"
        ? [read.input, takeInputBytes(read.remainder, MAX_QUEUED_INPUT_BYTES).bytes]
        : [],
    );
    this.#clearQueue();
    return inputs;
  }

  close(): void {
    this.#silence.stop();
    this.resolvePending({ outcome: "unavailable", reason: "stdio terminal handle is closed" });
    this.#clearQueue();
  }

  resolvePending(result: NodeTerminalHandleReadResult): void {
    this.#takingIn?.(result);
    this.#takingIn = null;
    while (this.#pendingReads.length > 0) {
      this.#pendingReads.shift()?.(result);
    }
  }

  fail(reason: string): void {
    if (this.#queueFailure !== null || this.#eof) return;
    this.#queueFailure = reason;
    this.#silence.stop();
    this.#clearQueue();
    this.resolvePending({ outcome: "unavailable", reason });
  }

  #clearQueue(): void {
    this.#queuedReads.length = 0;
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
    if (this.#isFilledTo(HOLD_INPUT_AT)) {
      this.#inputHeld = true;
      this.#holdInput?.(true);
    }
  }

  #isFilledTo(share: number): boolean {
    return (
      this.#queuedInputBytes > MAX_QUEUED_INPUT_BYTES * share ||
      this.#queuedLosslessReads > MAX_QUEUED_READS * share
    );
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
      this.#silence.endedBy(ArrayBuffer.isView(input) ? input : null, arrivedAtMs),
    );
    const admitted = admittedInput(input, arrivalRanges, retainedBytes);
    if (admitted === null) return;
    // Text is read faster than it is pasted: a wait for more would only cost frames.
    if (!isPlainText(admitted.input)) this.#intake.arrived(retainedBytes);
    const pending = this.#pendingReads.shift();
    if (pending !== undefined) {
      this.#overtaking.handedOut(admitted.input);
      this.#handedOutAt = arrivedAtMs;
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
