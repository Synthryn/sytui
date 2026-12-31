/** While someone waits for a Ctrl+C behind other input, frames are about this far apart. */
const CATCH_UP_FRAME_MS = 250;

/** Lets one owner stop frames from being drawn for a while; those asked for meanwhile wait. */
export class FrameHold {
  #hold: PromiseWithResolvers<void> | null = null;
  #drawing: Promise<void> = Promise.resolve();
  #closed = false;
  #drawnAtMs = 0;
  readonly #onDrawn: () => void;

  constructor(onDrawn: () => void) {
    this.#onDrawn = onDrawn;
  }

  get held(): boolean {
    return this.#hold !== null;
  }

  /**
   * Whether an app should read on instead of drawing: a Ctrl+C may wait behind input that has
   * arrived, and the last frame is not old yet.
   */
  canSkip(host: { readonly interruptWaiting: boolean }): boolean {
    return performance.now() - this.#drawnAtMs < CATCH_UP_FRAME_MS && host.interruptWaiting;
  }

  /** Start no more frames; resolves once the one being drawn is done. */
  hold(): Promise<void> {
    if (!this.#closed) this.#hold ??= Promise.withResolvers<void>();
    return this.#drawing;
  }

  release(): void {
    this.#hold?.resolve();
    this.#hold = null;
  }

  /** Release for good, so that waiting frames can be cancelled. */
  close(): void {
    this.#closed = true;
    this.release();
  }

  async draw<Output>(frame: () => Promise<Output>): Promise<Output> {
    while (this.#hold !== null) await this.#hold.promise;
    const drawn = frame();
    const settled = (): void => {
      this.#drawnAtMs = performance.now();
      this.#onDrawn();
    };
    this.#drawing = drawn.then(settled, settled);
    return drawn;
  }
}
