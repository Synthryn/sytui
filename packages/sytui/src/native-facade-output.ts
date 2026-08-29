import type {
  NativeAppliedCommit,
  NativeOutputChunk,
  NativeOutputWatermark,
  NativeSessionHandle,
} from "@sytui/host-node";
import { assertNativeOutputReceipt, type NativeOutputHandler } from "./native-output-boundary.ts";
import { assertNativeOutputAuthority } from "./native-output-authority.ts";

const MAX_NATIVE_OUTPUT_RECORD_BYTES = 4 * 1024 * 1024;

type NativeFramedSession = NativeSessionHandle &
  Required<Pick<NativeSessionHandle, "peekOutputWithProvenance" | "drainOutputWithProvenance">>;

export interface NativeOutputDrainResult {
  /** Whether the requested applied watermark was observed or had no output. */
  readonly watermarkSettled: boolean;
}

const MAX_PENDING_NATIVE_OUTPUT_COMPLETIONS = 256;

/** Retains applied watermarks that are waiting behind a later output record. */
export class NativeOutputCompletionQueue {
  readonly #pending: NativeOutputWatermark[] = [];

  remember(watermark: NativeOutputWatermark): void {
    if (this.#pending.some((pending) => sameNativeOutputWatermark(pending, watermark))) return;
    if (this.#pending.length >= MAX_PENDING_NATIVE_OUTPUT_COMPLETIONS) {
      throw new Error("native facade output completion queue is full");
    }
    this.#pending.push(watermark);
  }

  settle(
    current: NativeOutputWatermark | undefined,
    onComplete: ((watermark: NativeOutputWatermark) => void) | undefined,
  ): void {
    const completions = this.#pending.splice(0);
    if (
      current !== undefined &&
      !completions.some((pending) => sameNativeOutputWatermark(pending, current))
    ) {
      completions.push(current);
    }
    for (const watermark of completions) onComplete?.(watermark);
  }

  removeRootEpoch(rootEpoch: string): void {
    let write = 0;
    for (const watermark of this.#pending) {
      if (watermark.rootEpoch !== rootEpoch) {
        this.#pending[write] = watermark;
        write += 1;
      }
    }
    this.#pending.length = write;
  }

  clear(): void {
    this.#pending.length = 0;
  }
}

export function nativeOutputWatermark(applied: NativeAppliedCommit): NativeOutputWatermark {
  if (applied.frame === undefined || applied.frame.length === 0) {
    throw new Error("native applied commit is missing its frame correlation");
  }
  return Object.freeze({
    transaction: applied.transaction,
    frame: applied.frame,
    rootEpoch: applied.rootEpoch,
  });
}

export async function drainNativeFacadeOutput(options: {
  readonly onOutput: NativeOutputHandler | undefined;
  readonly outputSequence: number;
  readonly session: NativeSessionHandle | null;
  readonly setOutputSequence: (sequence: number) => void;
  /** Refuse the legacy flat queue when native output is the sole writer. */
  readonly requireFramedOutput?: boolean;
  /** Native applied commit watermark covering every drained output frame. */
  readonly watermark?: NativeOutputWatermark;
}): Promise<NativeOutputDrainResult> {
  const session = options.session;
  if (session === null) return Object.freeze({ watermarkSettled: true });
  if (hasFramedOutput(session)) {
    return drainFramedNativeOutput({ ...options, session }, session);
  }
  if (options.requireFramedOutput === true) {
    assertNativeOutputAuthority(session, options.onOutput);
  }
  let sequence = options.outputSequence;
  while (session.pendingOutput() > 0) {
    const pending = session.pendingOutput();
    const bytes = session.drainOutput(pending);
    if (bytes.byteLength === 0) throw new Error("native facade output drain made no progress");
    const onOutput = options.onOutput;
    if (onOutput === undefined) continue;
    const expectedFrameId = `native-${sequence + 1}`;
    const receipt = await onOutput(bytes, options.watermark);
    assertNativeOutputReceipt(receipt, bytes, expectedFrameId);
    sequence += 1;
    options.setOutputSequence(sequence);
  }
  return Object.freeze({ watermarkSettled: true });
}

async function drainFramedNativeOutput(
  options: {
    readonly onOutput: NativeOutputHandler | undefined;
    readonly outputSequence: number;
    readonly session: NativeSessionHandle;
    readonly setOutputSequence: (sequence: number) => void;
    readonly watermark?: NativeOutputWatermark;
  },
  session: NativeFramedSession,
): Promise<NativeOutputDrainResult> {
  let sequence = options.outputSequence;
  while (true) {
    const peek = session.peekOutputWithProvenance();
    if (peek === null) {
      if (session.pendingOutput() > 0) {
        throw new Error("native facade output queue reported bytes without a commit record");
      }
      return Object.freeze({ watermarkSettled: true });
    }
    const recordWatermark = nativeOutputChunkWatermark(peek);
    if (
      options.watermark !== undefined &&
      !sameNativeOutputWatermark(options.watermark, recordWatermark)
    ) {
      // A later commit is already framed in the queue. Leave it untouched so
      // its own applied witness can drain it on the next scheduler turn.
      return Object.freeze({ watermarkSettled: false });
    }
    const output = drainCompleteFramedOutputRecord(session, peek);
    const expectedFrameId = `native-${sequence + 1}`;
    const onOutput = options.onOutput;
    if (onOutput !== undefined) {
      const receipt = await onOutput(output, recordWatermark);
      assertNativeOutputReceipt(receipt, output, expectedFrameId);
      sequence += 1;
      options.setOutputSequence(sequence);
    }
    if (options.watermark !== undefined) {
      return Object.freeze({ watermarkSettled: true });
    }
  }
}

function drainCompleteFramedOutputRecord(
  session: NativeFramedSession,
  initial: NativeOutputChunk,
): Uint8Array {
  if (
    initial.total === 0 ||
    initial.total > MAX_NATIVE_OUTPUT_RECORD_BYTES ||
    initial.offset !== 0
  ) {
    throw new Error(
      "native facade framed output record did not start at a bounded zero offset; rebuild or install a current native artifact",
    );
  }
  const output = new Uint8Array(initial.total);
  let offset = 0;
  while (offset < initial.total) {
    const peek = session.peekOutputWithProvenance();
    if (peek === null) {
      throw new Error("native facade framed output ended before its declared total");
    }
    if (!sameNativeOutputRecord(peek, initial) || peek.offset !== offset) {
      throw new Error("native facade framed output chunk offset or witness was not contiguous");
    }
    if (peek.bytes.byteLength === 0) {
      throw new Error("native facade framed output drain made no progress");
    }
    const chunk = session.drainOutputWithProvenance(initial.total - offset);
    if (chunk === null || chunk.bytes.byteLength === 0) {
      throw new Error("native facade framed output drain made no progress");
    }
    if (!sameNativeOutputChunk(chunk, peek) || chunk.offset !== offset) {
      throw new Error("native facade framed output chunk offset or witness changed while draining");
    }
    if (chunk.bytes.byteLength > initial.total - offset) {
      throw new Error("native facade framed output chunk exceeded its declared total");
    }
    if (!sameBytesPrefix(peek.bytes, chunk.bytes)) {
      throw new Error("native facade framed output chunk bytes changed while draining");
    }
    output.set(chunk.bytes, offset);
    offset += chunk.bytes.byteLength;
  }
  return output;
}

function hasFramedOutput(session: NativeSessionHandle): session is NativeFramedSession {
  return (
    session.peekOutputWithProvenance !== undefined &&
    session.drainOutputWithProvenance !== undefined
  );
}

function nativeOutputChunkWatermark(chunk: NativeOutputChunk): NativeOutputWatermark {
  return Object.freeze({
    transaction: chunk.transaction,
    frame: chunk.frame,
    rootEpoch: chunk.rootEpoch,
  });
}

function sameNativeOutputWatermark(
  left: NativeOutputWatermark,
  right: NativeOutputWatermark,
): boolean {
  return (
    left.transaction === right.transaction &&
    left.frame === right.frame &&
    left.rootEpoch === right.rootEpoch
  );
}

function sameNativeOutputChunk(left: NativeOutputChunk, right: NativeOutputChunk): boolean {
  return sameNativeOutputRecord(left, right) && left.offset === right.offset;
}

function sameNativeOutputRecord(left: NativeOutputChunk, right: NativeOutputChunk): boolean {
  return (
    sameNativeOutputWatermark(
      nativeOutputChunkWatermark(left),
      nativeOutputChunkWatermark(right),
    ) && left.total === right.total
  );
}

function sameBytesPrefix(value: Uint8Array, prefix: Uint8Array): boolean {
  if (prefix.byteLength > value.byteLength) return false;
  for (let index = 0; index < prefix.byteLength; index += 1) {
    if (value[index] !== prefix[index]) return false;
  }
  return true;
}
