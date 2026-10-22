import type { NativeOutputWatermark, NativeSessionHandle } from "@sytui/host-node";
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

/** Serializes native output drains and settles applied witnesses in order. */
export class NativeFacadeOutputQueue {
  readonly #nativeOutputAuthority: boolean;
  readonly #onComplete: ((watermark: NativeOutputWatermark) => void) | undefined;
  readonly #onOutput: NativeOutputHandler | undefined;
  readonly #recordError: (error: unknown) => void;
  readonly #session: () => NativeSessionHandle | null;
  readonly #completions = new NativeOutputCompletionQueue();
  readonly #prepared = new Set<string>();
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

  prepare(transaction: string): void {
    if (this.#session()?.presentCommit !== undefined) this.#prepared.add(transaction);
  }

  async discardPrepared(transaction: string): Promise<void> {
    if (this.#prepared.delete(transaction))
      await this.#session()?.presentCommit?.(transaction, true);
  }

  queue(watermark?: NativeOutputWatermark, discard = false): Promise<NativeOutputDrainResult> {
    const operation = this.#tail.then(async () => {
      if (watermark !== undefined && this.#prepared.delete(watermark.transaction)) {
        await this.#session()?.presentCommit?.(watermark.transaction, discard);
      }
      return await drainNativeFacadeOutput({
        onOutput: discard ? undefined : this.#onOutput,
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
    this.#completions.clear();
  }
}
