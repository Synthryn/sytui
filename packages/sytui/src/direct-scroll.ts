import type { NativeAppliedCommit, NativeGeometryPlacement } from "./host/index.ts";
import type { DirectInstance, DirectRect, DirectScrollInfo } from "./react/index.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";

export interface DirectScrollOptions {
  readonly graph: DirectInteractionGraph;
  /** Moves a scroll container to an absolute row; `DirectRoot.scrollTo` plus a frame request. Without it nothing scrolls. */
  readonly scrollTo?: (instance: DirectInstance, row: number) => void;
  /** Called right after `scrollTo` with the placement the gesture moved, so the element can report the move before its frame. */
  readonly onScroll?: (
    instance: DirectInstance,
    row: number,
    placement: NativeGeometryPlacement,
  ) => void;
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
  /** The border box of a node in the last accepted commit, or null when that commit did not place it. */
  rect(node: bigint): DirectRect | null;
  /** The size of a node's content box (inside border and padding) in the last accepted commit, or null. */
  contentSize(node: bigint): { readonly width: number; readonly height: number } | null;
  /** The scroll offset and extent of a node in the last accepted commit, or null when that commit did not place it. */
  scrollInfo(node: bigint): DirectScrollInfo | null;
  /** The content box of a node in the last accepted commit, or null. */
  contentRect(node: bigint): DirectRect | null;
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
  readonly #onScroll: DirectScrollOptions["onScroll"];
  #placements: readonly NativeGeometryPlacement[] = [];
  /** Built on the first gesture of a commit: scrolling is rare next to commits. */
  #index: ReadonlyMap<string, NativeGeometryPlacement> | null = null;
  /** Rows requested since the commit that last showed them; a burst of wheel reports lands before its frame. */
  readonly #pending = new Map<string, { row: number; frames: number }>();
  /**
   * The container a gesture last scrolled and the commits since. A burst targets the node under
   * the pointer when it arrived; a virtual list unmounts that node while scrolling, and the rest
   * of the burst continues in the container instead of landing on nothing.
   */
  #recent: { node: string; frames: number } | null = null;

  constructor(options: DirectScrollOptions) {
    this.#graph = options.graph;
    this.#scrollTo = options.scrollTo;
    this.#onScroll = options.onScroll;
  }

  accept(commit: NativeAppliedCommit | null): void {
    this.#placements = commit?.geometry?.placements ?? [];
    this.#index = null;
    if (this.#recent !== null) {
      this.#recent.frames += 1;
      if (this.#recent.frames >= PENDING_FRAMES) this.#recent = null;
    }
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

  rect(node: bigint): DirectRect | null {
    const placement = this.#lookup().get(String(node));
    if (placement === undefined) return null;
    const { column, row, width, height } = placement.rect;
    return { column, row, width, height };
  }

  contentSize(node: bigint): { readonly width: number; readonly height: number } | null {
    const placement = this.#lookup().get(String(node));
    if (placement === undefined) return null;
    return { width: placement.contentRect.width, height: placement.contentRect.height };
  }

  scrollInfo(node: bigint): DirectScrollInfo | null {
    const placement = this.#lookup().get(String(node));
    if (placement === undefined) return null;
    const { rows, columns } = placement.scrollOffset;
    const { width, height } = placement.scrollExtent;
    return { offset: { row: rows, column: columns }, extent: { width, height } };
  }

  contentRect(node: bigint): DirectRect | null {
    const placement = this.#lookup().get(String(node));
    if (placement === undefined) return null;
    const { column, row, width, height } = placement.contentRect;
    return { column, row, width, height };
  }

  scroll(node: bigint, step: ScrollStep): boolean {
    const index = this.#lookup();
    const seen = new Set<string>();
    let at =
      index.get(String(node)) ?? (this.#recent === null ? undefined : index.get(this.#recent.node));
    const modal = this.#graph.topModal();
    // The owner chain is the native layout parentage; a repeated owner would loop forever.
    for (; at !== undefined && !seen.has(at.nativeNode); at = this.#owner(index, at)) {
      seen.add(at.nativeNode);
      if (this.#scrollOne(at, step, modal)) {
        this.#recent = { node: at.nativeNode, frames: 0 };
        return true;
      }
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

  #scrollOne(
    placement: NativeGeometryPlacement,
    step: ScrollStep,
    modal: DirectInstance | undefined,
  ): boolean {
    const max = Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
    if (max === 0) return false;
    const current = this.#pending.get(placement.nativeNode)?.row ?? placement.scrollOffset.rows;
    const row = Math.min(
      max,
      Math.max(0, step({ row: current, max, page: Math.max(1, placement.contentRect.height - 1) })),
    );
    if (row === current) return false;
    const instance = this.#target(placement);
    if (instance === null || this.#scrollTo === undefined || !reachable(instance, modal)) {
      return false;
    }
    this.#pending.set(placement.nativeNode, { row, frames: 0 });
    this.#scrollTo(instance, row);
    this.#onScroll?.(instance, row, placement);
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

/**
 * The page beneath an open modal overlay is inert: only a container inside the overlay scrolls,
 * or one on the system layer above it. The live tree decides, since the host still routes the
 * reports read before the frame that publishes the overlay.
 */
function reachable(instance: DirectInstance, modal: DirectInstance | undefined): boolean {
  if (modal === undefined) return true;
  for (let at: DirectInstance | null = instance; at !== null; at = at.parent) {
    if (at === modal || (at.kind === "overlay" && at.props.layer === "system")) return true;
  }
  return false;
}

export function createDirectScroll(options: DirectScrollOptions): DirectScroll {
  return new Scroll(options);
}
