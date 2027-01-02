import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import { isDisabled, propFunction } from "./direct-interaction-props.ts";
import type { DirectScroll } from "./direct-scroll.ts";
import {
  publicInstanceOf,
  type DirectInstance,
  type DirectRect,
  type DirectScrollInfo,
} from "./react/index.ts";
import { append } from "./runtime/append.ts";
import { isWidthWatch } from "./runtime/width-watch.ts";

/** Fires `onLayoutChange`, `onScroll` and `onExitSettled` on the elements that watch for them. */
export class LayoutWatch {
  readonly #graph: DirectInteractionGraph;
  readonly #scroll: DirectScroll;
  readonly #batch: (run: () => void) => void;
  /** What each `onLayoutChange` watcher last saw, as a comparable string. */
  readonly #seenLayouts = new Map<bigint, string>();
  /** The offset each `onScroll` watcher last saw. */
  readonly #seenOffsets = new Map<bigint, string>();
  /** The exits settled by the commits not yet told; null when there is no such commit. */
  #settled: string[] | null = null;
  /** Whether none of those commits changed a width. */
  #keptWidths = true;

  constructor(
    graph: DirectInteractionGraph,
    scroll: DirectScroll,
    batch: (run: () => void) => void,
  ) {
    this.#graph = graph;
    this.#scroll = scroll;
    this.#batch = batch;
  }

  /** Takes in an accepted commit; `settled` names the nodes the engine has nothing left to play on. */
  accept(settled: readonly string[] = []): void {
    append((this.#settled ??= []), settled);
    this.#keptWidths &&= this.#scroll.keptWidths();
  }

  /**
   * For the commits taken in since the last call, `onLayoutChange` on each watcher whose placement
   * or scroll state differs from what it last saw, and `onExitSettled` on each settled node.
   */
  fire(): void {
    const settled = this.#settled;
    if (settled === null) return;
    this.#settled = null;
    const keptWidths = this.#keptWidths;
    this.#keptWidths = true;
    const calls: (() => unknown)[] = [];
    for (const node of settled) this.#finishExit(BigInt(node), calls);
    const watchers = this.#graph.layoutWatchers();
    for (const seen of [this.#seenLayouts, this.#seenOffsets]) {
      for (const node of seen.keys()) {
        if (!watchers.has(node)) seen.delete(node);
      }
    }
    for (const [node, instance] of watchers) {
      const handler = propFunction(instance, "onLayoutChange");
      const isOfWidth =
        handler !== null && isWidthWatch(handler) && propFunction(instance, "onScroll") === null;
      if (isOfWidth && keptWidths && this.#seenLayouts.has(node)) continue;
      const rect = this.#scroll.rect(node);
      const contentRect = this.#scroll.contentRect(node);
      const scroll = this.#scroll.scrollInfo(node);
      if (rect === null || contentRect === null || scroll === null) {
        this.#seenLayouts.delete(node);
        this.#seenOffsets.delete(node);
        continue;
      }
      const { offset, extent } = scroll;
      const seen = isOfWidth
        ? String(contentRect.width)
        : JSON.stringify([rect, contentRect, offset, extent]);
      if (this.#seenLayouts.get(node) !== seen) {
        this.#seenLayouts.set(node, seen);
        if (handler !== null && !isDisabled(instance)) {
          const event = Object.freeze({
            type: "layoutchange",
            rect,
            contentRect,
            scrollOffset: offset,
            scrollExtent: extent,
            target: publicInstanceOf(instance),
          });
          calls.push(() => handler(event));
        }
      }
      this.#fireScroll(node, instance, scroll, contentRect, calls);
    }
    // One commit for all of them. Each still keeps an error of its handler to itself.
    if (calls.length > 0)
      this.#batch(() => {
        for (const call of calls) this.#batch(call);
      });
  }

  #finishExit(node: bigint, calls: (() => unknown)[]): void {
    const instance = this.#graph.resolve(node);
    const handler = instance === undefined ? null : propFunction(instance, "onExitSettled");
    if (handler !== null) calls.push(() => handler(undefined));
  }

  /** `onScroll` when Rust moved the element since the last accepted commit; the first sight only records the offset. */
  #fireScroll(
    node: bigint,
    instance: DirectInstance,
    { offset, extent }: DirectScrollInfo,
    contentRect: DirectRect,
    calls: (() => unknown)[],
  ): void {
    const moved = `${offset.row},${offset.column}`;
    const before = this.#seenOffsets.get(node);
    this.#seenOffsets.set(node, moved);
    if (before === undefined || before === moved) return;
    const handler = propFunction(instance, "onScroll");
    if (handler === null || isDisabled(instance)) return;
    const event = Object.freeze({
      type: "scroll",
      scrollOffset: offset,
      scrollExtent: extent,
      contentRect,
      target: publicInstanceOf(instance),
    });
    calls.push(() => handler(event));
  }
}
