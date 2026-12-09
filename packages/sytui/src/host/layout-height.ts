import type { InputEvent } from "./index.ts";
import type { TerminalScreenGeometry } from "./screen.ts";

type Geometry = Pick<TerminalScreenGeometry, "renderHeight" | "terminalHeight">;

/**
 * The rows the layout is given. By default the render region; an app whose region follows its
 * content (an auto-height footer) lays out under a cap instead, then sizes the region to fit.
 */
export class LayoutHeight {
  #cap: ((terminalHeight: number) => number) | null = null;
  readonly #current: () => Geometry;

  constructor(current: () => Geometry) {
    this.#current = current;
  }

  set(cap: (terminalHeight: number) => number): void {
    this.#cap = cap;
  }

  rows({ renderHeight, terminalHeight } = this.#current()): number {
    return this.#cap?.(terminalHeight) ?? renderHeight;
  }

  /** A resize reports the render region; the interaction viewport is the layout height. */
  resizes(events: readonly InputEvent[]): readonly InputEvent[] {
    if (this.#cap === null) return events;
    const rows = this.rows();
    return events.map((event) => (event.type === "resize" ? { ...event, rows } : event));
  }
}
