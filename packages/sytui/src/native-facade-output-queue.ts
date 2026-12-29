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
    const presented = watermark !== undefined && this.#presented.delete(watermark.transaction);
    const operation = this.#tail.then(async () => {
      if (watermark !== undefined && this.#prepared.delete(watermark.transaction)) {
        await this.#session()?.presentCommit?.(watermark.transaction, discard);
      }
      return await drainNativeFacadeOutput({
        onOutput: discard && !presented ? undefined : this.#onOutput,
        outputSequence: this.#sequence,
        session: this.#session(),
        setOutputSequence: (sequence) => {
          this.#sequence = sequence;
        },
        requireFramedOutput: this.#nativeOutputAuthority,
        ...(watermark === undefined ? {} : { watermark }),
      });
    });
    this.#tail = operation.then(
      () => undefined,
      (error: unknown) => {
        this.#failure ??= error;
        this.#recordError(error);
      },
    );
    return operation;
  }

  queueAndSettle(): Promise<void> {
    return this.queue().then((result) => {
      if (result.watermarkSettled) this.settle();
      return undefined;
    });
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
