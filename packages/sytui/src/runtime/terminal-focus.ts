/** How long a key press or click stands for a focus report a terminal never sent. */
const INPUT_MEANS_FOCUS_MS = 10_000;

/** Whether the terminal window an app runs in has the focus, as its focus reports say. */
export class TerminalFocus {
  #focused: boolean | null = null;
  #lastInput: number | null = null;
  readonly #listeners = new Set<(focused: boolean) => void>();

  /** `null` until the first report: a terminal without focus reports never leaves it. */
  get focused(): boolean | null {
    return this.#focused;
  }

  report(value: boolean): void {
    if (value === this.#focused) return;
    this.#focused = value;
    for (const listener of this.#listeners) listener(value);
  }

  /** A key press or click reached the app, so the person is at this window. */
  noteInput(): void {
    this.#lastInput = performance.now();
  }

  typedRecently(): boolean {
    return this.#lastInput !== null && performance.now() - this.#lastInput < INPUT_MEANS_FOCUS_MS;
  }

  onChange(listener: (focused: boolean) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }
}
