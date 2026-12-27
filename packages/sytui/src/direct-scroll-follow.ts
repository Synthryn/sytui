import type { NativePointer } from "./direct-event-records.ts";
import type { DirectEventsOptions } from "./direct-event-types.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { DirectScroll } from "./direct-scroll.ts";

export interface ScrollFollowOptions {
  readonly graph: DirectInteractionGraph;
  readonly scroll: DirectScroll;
  readonly batch: (run: () => void) => void;
  readonly nodeAt: DirectEventsOptions["nodeAt"];
  /** Whether a button is held: what it captured stays hovered. */
  readonly held: () => boolean;
  readonly hover: (node: bigint | null) => void;
}

/**
 * After a scroll: tells the scroll observers, and moves hover to what is now under the pointer.
 * A commit that also moved focus scrolled the focused element into view; that closes nothing.
 */
export class ScrollFollow {
  /** Where the terminal last reported the pointer; null once it left the terminal or the grid changed. */
  pointerAt: NativePointer | null = null;
  /** Whether the last input was a key: the pointer rests, and hover follows only the scroll. */
  afterKey = false;
  #rehover = false;
  #focusAtCommit: bigint | null = null;
  readonly #options: ScrollFollowOptions;

  constructor(options: ScrollFollowOptions) {
    this.#options = options;
  }

  /** Once per accepted commit, after the scroll state took it in. */
  accept(): void {
    const { graph, scroll, batch, nodeAt, held, hover } = this.#options;
    const focused = graph.focusedNode();
    const revealed = focused !== this.#focusAtCommit;
    this.#focusAtCommit = focused;
    const scrolled = scroll.scrolled();
    if (scrolled.length === 0 && !this.#rehover) return;
    this.#rehover = false;
    // Past this commit: what hover and the observers change renders as a commit of its own.
    queueMicrotask(() => {
      batch(() => {
        for (const node of revealed ? [] : scrolled) {
          const instance = graph.resolve(BigInt(node));
          if (instance !== undefined) graph.observeScroll(instance);
        }
      });
      const at = this.pointerAt;
      if (at === null || held()) return;
      const node = nodeAt?.(at.column, at.row) ?? null;
      // The applied frame still shows a node that has since left, such as a tooltip this scroll
      // closed: the commit that paints without it answers instead.
      if (node !== null && graph.resolve(node) === undefined) {
        this.#rehover = true;
        return;
      }
      hover(node);
    });
  }
}
