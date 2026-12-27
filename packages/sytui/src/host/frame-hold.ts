/** Lets one owner stop frames from being drawn for a while; those asked for meanwhile wait. */
export class FrameHold {
  #hold: PromiseWithResolvers<void> | null = null;
  #drawing: Promise<void> = Promise.resolve();
  #closed = false;

  get held(): boolean {
    return this.#hold !== null;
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
    this.#drawing = drawn.then(
      () => undefined,
      () => undefined,
    );
    return drawn;
  }
}
