/** Makes the terminal report the mouse, or hands the mouse back to it. */
export type ApplyMouseReporting = (reporting: boolean) => Promise<void>;

/**
 * Whether the app wants the terminal to report the mouse. The wish holds from before the session
 * starts until it closes; suspend and resume leave it alone.
 */
export class NativeMouseReporting {
  #wanted = true;
  #apply: ApplyMouseReporting | null = null;
  #settled: Promise<void> = Promise.resolve();
  readonly #onFailure: (cause: unknown) => void;

  constructor(onFailure: (cause: unknown) => void) {
    this.#onFailure = onFailure;
  }

  get wanted(): boolean {
    return this.#wanted;
  }

  set(wanted: boolean): void {
    if (wanted === this.#wanted) return;
    this.#wanted = wanted;
    if (this.#apply !== null) void this.#run(this.#apply).catch(this.#onFailure);
  }

  /** Called once the session can take the mouse; applies what is wanted by then. */
  bind(apply: ApplyMouseReporting): Promise<void> {
    this.#apply = apply;
    return this.#run(apply);
  }

  unbind(): void {
    this.#apply = null;
  }

  /** Resolves once every change so far has reached the terminal or failed. */
  settled(): Promise<void> {
    return this.#settled;
  }

  #run(apply: ApplyMouseReporting): Promise<void> {
    const operation = apply(this.#wanted);
    const previous = this.#settled;
    this.#settled = operation.then(
      () => previous,
      () => previous,
    );
    return operation;
  }
}
