import type { InputInteractionReceipt } from "./host/index.ts";
import type { DirectInstance } from "./react/index.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import { styleNodesAfter, type NativePointer } from "./direct-event-records.ts";
import { hasHandler } from "./direct-interaction-props.ts";

const HOVER_PROPS: readonly string[] = ["onHoverStart", "onHoverEnd"];

/**
 * What the pointer is over: the elements told of hover, and the nodes the `hover:` and `active:`
 * styles are read from.
 */
export class Hover {
  readonly #graph: DirectInteractionGraph;
  readonly #fire: (
    instance: DirectInstance,
    name: "onHoverStart" | "onHoverEnd",
    type: "hoverstart" | "hoverend",
  ) => void;
  readonly #onStyleNodes: (() => void) | undefined;
  #hovered: readonly DirectInstance[] = [];
  /** The hover owner and pressed node bridge subtrees are styled from (native node ids). */
  #styleHover: bigint | null = null;
  #styleActive: bigint | null = null;

  constructor(
    graph: DirectInteractionGraph,
    fire: (
      instance: DirectInstance,
      name: "onHoverStart" | "onHoverEnd",
      type: "hoverstart" | "hoverend",
    ) => void,
    onStyleNodes: (() => void) | undefined,
  ) {
    this.#graph = graph;
    this.#fire = fire;
    this.#onStyleNodes = onStyleNodes;
  }

  get styleHover(): bigint | null {
    return this.#styleHover;
  }

  get styleActive(): bigint | null {
    return this.#styleActive;
  }

  /** The pointer is over `node`, or over nothing: ends hover on what it left and starts it on what it entered. */
  enter(node: bigint | null): void {
    const next: DirectInstance[] = [];
    let at = node === null ? undefined : this.#graph.resolve(node);
    for (; at !== undefined; at = at.parent ?? undefined) {
      if (hasHandler(at, HOVER_PROPS)) next.push(at);
    }
    const previous = this.#hovered;
    this.#hovered = next;
    for (const instance of previous) {
      if (!next.includes(instance)) this.#fire(instance, "onHoverEnd", "hoverend");
    }
    for (const instance of next.toReversed()) {
      if (!previous.includes(instance)) this.#fire(instance, "onHoverStart", "hoverstart");
    }
  }

  /** Hover owner and pressed node as the host lowering reads them from the pointer receipts. */
  track(input: NativePointer, receipt: InputInteractionReceipt | null): void {
    const before = { hovered: this.#styleHover, active: this.#styleActive };
    const { hovered, active } = styleNodesAfter(input, receipt, before);
    this.setStyleNodes(hovered, active);
  }

  setStyleNodes(hover: bigint | null, active: bigint | null): void {
    if (hover === this.#styleHover && active === this.#styleActive) return;
    this.#styleHover = hover;
    this.#styleActive = active;
    this.#onStyleNodes?.();
  }
}
