const REFRESH_MS = 250;

/**
 * The overlay's state as a React external store. The label refreshes on a timer that runs only
 * while the overlay is visible, so a hidden overlay costs nothing and a visible one does not
 * re-render on every frame it measures (which would feed back into more frames).
 */
export class OverlayStore {
  readonly #describe: () => string;
  readonly #listeners = new Set<() => void>();
  #label: string | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(describe: () => string) {
    this.#describe = describe;
  }

  /** The text to show, or null while hidden. */
  readonly snapshot = (): string | null => this.#label;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  toggle(): void {
    if (this.#label !== null) {
      this.dispose();
      this.#publish(null);
      return;
    }
    this.#timer = setInterval(() => {
      const next = this.#describe();
      if (next !== this.#label) this.#publish(next);
    }, REFRESH_MS);
    this.#timer.unref();
    this.#publish(this.#describe());
  }

  dispose(): void {
    clearInterval(this.#timer ?? undefined);
    this.#timer = null;
  }

  #publish(label: string | null): void {
    this.#label = label;
    for (const listener of this.#listeners) listener();
  }
}
