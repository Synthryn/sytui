import type { NativeAppliedCommit, NativeGeometryPlacement } from "@sytui/host-node";
import type { DirectInstance } from "@sytui/react";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";

export interface DirectScrollOptions {
  readonly graph: DirectInteractionGraph;
  /** Moves a scroll container to an absolute row; `DirectRoot.scrollTo` plus a frame request. */
  readonly scrollTo: (instance: DirectInstance, row: number) => void;
}

/** What one scroll container offers a gesture: where it is, where it ends, and how big a page is. */
export interface ScrollView {
  readonly row: number;
  readonly max: number;
  readonly page: number;
}

/** The row a gesture wants for `view`; the container is skipped when this equals `view.row`. */
export type ScrollStep = (view: ScrollView) => number;

/** A requested row stays authoritative until a committed frame shows it, or this many frames passed. */
const PENDING_FRAMES = 3;

export interface DirectScroll {
  /** Records the accepted commit's geometry, the only source of scroll extents and offsets. */
  accept(commit: NativeAppliedCommit | null): void;
  /** Scrolls the innermost container at or above `node` that can move under `step`; false when none can. */
  scroll(node: bigint, step: ScrollStep): boolean;
}

/** Whole rows to move by a wheel report. */
export const wheelStep =
  (rows: number): ScrollStep =>
  ({ row }) =>
    row + rows;

/** The scroll step a plain navigation key performs, or null for any other key; semantic events say `ArrowDown`, parser records `down`. */
export function keyStep(key: string): ScrollStep | null {
  switch (key.toLowerCase().replace(/^arrow/u, "")) {
    case "up":
      return ({ row }) => row - 1;
    case "down":
      return ({ row }) => row + 1;
    case "pageup":
      return ({ row, page }) => row - page;
    case "pagedown":
      return ({ row, page }) => row + page;
    case "home":
      return () => 0;
    case "end":
      return ({ max }) => max;
    default:
      return null;
  }
}

class Scroll implements DirectScroll {
  readonly #graph: DirectInteractionGraph;
  readonly #scrollTo: DirectScrollOptions["scrollTo"];
  #placements: readonly NativeGeometryPlacement[] = [];
  /** Built on the first gesture of a commit: scrolling is rare next to commits. */
  #index: ReadonlyMap<string, NativeGeometryPlacement> | null = null;
  /** Rows requested since the commit that last showed them; a burst of wheel reports lands before its frame. */
  readonly #pending = new Map<string, { row: number; frames: number }>();

  constructor(options: DirectScrollOptions) {
    this.#graph = options.graph;
    this.#scrollTo = options.scrollTo;
  }

  accept(commit: NativeAppliedCommit | null): void {
    this.#placements = commit?.geometry?.placements ?? [];
    this.#index = null;
    if (this.#pending.size === 0) return;
    const index = this.#lookup();
    for (const [node, request] of this.#pending) {
      request.frames += 1;
      if (
        request.frames >= PENDING_FRAMES ||
        index.get(node)?.scrollOffset.rows === request.row ||
        !index.has(node)
      ) {
        this.#pending.delete(node);
      }
    }
  }

  scroll(node: bigint, step: ScrollStep): boolean {
    const index = this.#lookup();
    const seen = new Set<string>();
    let at = index.get(String(node));
    // The owner chain is the native layout parentage; a repeated owner would loop forever.
    for (; at !== undefined && !seen.has(at.nativeNode); at = this.#owner(index, at)) {
      seen.add(at.nativeNode);
      if (this.#scrollOne(at, step)) return true;
    }
    return false;
  }

  #owner(
    index: ReadonlyMap<string, NativeGeometryPlacement>,
    placement: NativeGeometryPlacement,
  ): NativeGeometryPlacement | undefined {
    return placement.nativeOwner === null ? undefined : index.get(placement.nativeOwner);
  }

  #lookup(): ReadonlyMap<string, NativeGeometryPlacement> {
    this.#index ??= new Map(this.#placements.map((placement) => [placement.nativeNode, placement]));
    return this.#index;
  }

  #scrollOne(placement: NativeGeometryPlacement, step: ScrollStep): boolean {
    const max = Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
    if (max === 0) return false;
    const current = this.#pending.get(placement.nativeNode)?.row ?? placement.scrollOffset.rows;
    const row = Math.min(
      max,
      Math.max(0, step({ row: current, max, page: Math.max(1, placement.contentRect.height - 1) })),
    );
    if (row === current) return false;
    const instance = this.#target(placement);
    if (instance === null) return false;
    this.#pending.set(placement.nativeNode, { row, frames: 0 });
    this.#scrollTo(instance, row);
    return true;
  }

  /** Only a node the React tree emitted as a view can take an offset; bridge subtrees scroll themselves. */
  #target(placement: NativeGeometryPlacement): DirectInstance | null {
    const node = BigInt(placement.nativeNode);
    const instance = this.#graph.resolve(node);
    if (instance === undefined || instance.handle.node !== node) return null;
    return instance.kind === "view" || instance.kind === "scroll-area" ? instance : null;
  }
}

export function createDirectScroll(options: DirectScrollOptions): DirectScroll {
  return new Scroll(options);
}
