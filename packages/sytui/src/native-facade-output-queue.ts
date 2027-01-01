import type {
  NativeAppliedCommit,
  NativeOutputWatermark,
  NativeSessionHandle,
} from "./host/index.ts";
import {
  drainNativeFacadeOutput,
  type NativeOutputDrainResult,
  NativeOutputCompletionQueue,
} from "./native-facade-output.ts";
import type { NativeOutputHandler } from "./native-output-boundary.ts";

interface NativeFacadeOutputQueueOptions {
  readonly nativeOutputAuthority: boolean;
  readonly onComplete: ((watermark: NativeOutputWatermark) => void) | undefined;
  readonly onOutput: NativeOutputHandler | undefined;
  readonly recordError: (error: unknown) => void;
  readonly session: () => NativeSessionHandle | null;
}

const NOTHING_LEFT: NativeOutputDrainResult = Object.freeze({ watermarkSettled: true });

export class NativeFacadeOutputQueue {
  readonly #nativeOutputAuthority: boolean;
  readonly #onComplete: ((watermark: NativeOutputWatermark) => void) | undefined;
  readonly #onOutput: NativeOutputHandler | undefined;
  readonly #recordError: (error: unknown) => void;
  readonly #session: () => NativeSessionHandle | null;
  readonly #completions = new NativeOutputCompletionQueue();
  readonly #prepared = new Set<string>();
  readonly #presented = new Set<string>();
  #tail: Promise<void> = Promise.resolve();
  #failure: unknown = null;
  #sequence = 0;
  #abandoned = false;
  #finished = false;
  #onMoved: (() => void) | null = null;

  constructor(options: NativeFacadeOutputQueueOptions) {
    this.#nativeOutputAuthority = options.nativeOutputAuthority;
    this.#onComplete = options.onComplete;
    this.#onOutput = options.onOutput;
    this.#recordError = options.recordError;
    this.#session = options.session;
  }

  get tail(): Promise<void> {
    return this.#tail;
  }

  get failure(): unknown {
    return this.#failure;
  }

  /** Notes who decides about the frame of a commit: the caller of `queue`, or no one once native wrote it. */
  prepare({ transaction, presented }: NativeAppliedCommit): void {
    if (this.#session()?.presentCommit === undefined) return;
    (presented === true ? this.#presented : this.#prepared).add(transaction);
  }

  async discardPrepared(transaction: string): Promise<void> {
    if (this.#prepared.delete(transaction))
      await this.#session()?.presentCommit?.(transaction, true);
  }

  /** Lets a commit write its frame and delivers the bytes, or discards both. A frame native already wrote is always delivered: the next one is a change to it. */
  queue(watermark?: NativeOutputWatermark, discard = false): Promise<NativeOutputDrainResult> {
    if (this.#finished) return this.#tail.then(() => NOTHING_LEFT);
    const presented = watermark !== undefined && this.#presented.delete(watermark.transaction);
    const operation = this.#tail.then(() =>
      this.#deliver(watermark, discard, discard && !presented ? undefined : this.#onOutput),
    );
    this.#tail = operation.then(
      () => this.#onMoved?.(),
      (error: unknown) => {
        this.#failure ??= error;
        this.#recordError(error);
      },
    );
    return operation;
  }

  /** `moved` runs each time the terminal has taken what was queued. */
  watch(moved: () => void): void {
    this.#onMoved = moved;
  }

  /** The session is about to close under a terminal that stopped reading: what is still queued has nowhere to go. */
  abandon(): void {
    this.#abandoned = true;
  }

  async #deliver(
    watermark: NativeOutputWatermark | undefined,
    discard: boolean,
    onOutput: NativeOutputHandler | undefined,
  ): Promise<NativeOutputDrainResult> {
    if (this.#abandoned) return NOTHING_LEFT;
    try {
      if (watermark !== undefined && this.#prepared.delete(watermark.transaction)) {
        await this.#session()?.presentCommit?.(watermark.transaction, discard);
      }
      return await drainNativeFacadeOutput({
        onOutput,
        outputSequence: this.#sequence,
        session: this.#session(),
        setOutputSequence: (sequence) => {
          this.#sequence = sequence;
        },
        requireFramedOutput: this.#nativeOutputAuthority,
        ...(watermark === undefined ? {} : { watermark }),
      });
    } catch (error: unknown) {
      if (this.#abandoned) return NOTHING_LEFT;
      throw error;
    }
  }

  queueAndSettle(): Promise<void> {
    return this.queue().then((result) => {
      if (result.watermarkSettled) this.settle();
      return undefined;
    });
  }

  /**
   * Delivers what the session still holds, as the last one to read from it: the session closes next.
   * Who queues later waits for this delivery and gets nothing more.
   */
  finish(): Promise<void> {
    const last = this.queueAndSettle();
    this.#finished = true;
    return last;
  }

  remember(watermark: NativeOutputWatermark): void {
    this.#completions.remember(watermark);
  }

  settle(current?: NativeOutputWatermark): void {
    this.#completions.settle(current, this.#onComplete);
  }

  removeRootEpoch(rootEpoch: string): void {
    this.#completions.removeRootEpoch(rootEpoch);
  }

  clear(): void {
    this.#presented.clear();
    this.#completions.clear();
  }
}
