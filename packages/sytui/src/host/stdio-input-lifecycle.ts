import type { StdioInputOwnership, StdioInputStream } from "./stdio.ts";

/** Owns only the stdin flow transition required by one terminal handle. */
export class StdioInputLifecycle {
  readonly #input: StdioInputStream;
  readonly #ownership: StdioInputOwnership;
  readonly #wasPaused: boolean | null;
  #started = false;
  #released = false;

  constructor(input: StdioInputStream, ownership: unknown) {
    this.#input = input;
    this.#ownership = ownership === "borrowed" ? "borrowed" : "owned";
    this.#wasPaused = this.#ownership === "borrowed" ? readInputPaused(input) : null;
  }

  get ownership(): StdioInputOwnership {
    return this.#ownership;
  }

  start(): void {
    if (this.#ownership === "borrowed" && this.#wasPaused !== true) return;
    this.#started = true;
    this.#input.resume();
  }

  release(): void {
    if (this.#released) return;
    if (this.#started) this.#input.pause();
    this.#released = true;
  }
}

function readInputPaused(input: StdioInputStream): boolean | null {
  try {
    return typeof input.isPaused === "function" ? input.isPaused() : null;
  } catch {
    // A throwing accessor leaves a borrowed stream's flow untouched.
    return null;
  }
}
