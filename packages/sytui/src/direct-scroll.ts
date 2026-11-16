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
  /** Whether animations must be skipped (`prefers-reduced-motion`), asked per gesture. */
  readonly reducedMotion?: () => boolean;
  readonly feel?: ScrollFeel;
}

/** The clock and constants of the feel of scrolling; tests inject their own. */
export interface ScrollFeel {
  /** Milliseconds on a monotonic clock; default `performance.now`. */
  readonly now?: () => number;
  /** Runs `tick` after `ms` milliseconds; default `setTimeout`. */
  readonly after?: (tick: () => void, ms: number) => void;
  /** Rows of a lone wheel notch; 1 turns acceleration off. Default 3. */
  readonly notchRows?: number;
  /** Whether page, end and scrollbar jumps glide. Default true. */
  readonly animate?: boolean;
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

/** Rows a lone wheel notch moves, like a browser. */
const NOTCH_ROWS = 3;
/** Wheel reports closer than this are one stream (a trackpad, a spinning wheel), not notches. */
const NOTCH_GAP_MS = 32;
/** A glide runs at the frame rate the host commits at. */
const FRAME_MS = 16;
/** A jump of fewer rows is just made. */
const MIN_GLIDE_ROWS = 2;
const MIN_GLIDE_MS = 100;
const MAX_GLIDE_MS = 150;
const GLIDE_MS_PER_ROW = 2;

function afterTimeout(tick: () => void, ms: number): void {
  setTimeout(tick, ms).unref();
}

export interface DirectScroll {
  /** Records the accepted commit's geometry, the only source of scroll extents and offsets. */
  accept(commit: NativeAppliedCommit | null): void;
  /** Scrolls the innermost container at or above `node` that can move under `step`; false when none can. `smooth` glides there when the distance is worth it. */
  scroll(node: bigint, step: ScrollStep, smooth?: boolean): boolean;
  /** A wheel report of `delta` rows (one notch is `notchRows`, a dense stream one row each) over `node`. */
  wheel(node: bigint, delta: number): boolean;
  /** Moves exactly the container `node` to `row`, gliding when `smooth`; false when it cannot move there. */
  scrollContainer(node: bigint, row: number, smooth: boolean): boolean;
  /** Ends the glide of the container `node`, where it stands. */
  stop(node: bigint): void;
  /** The border box of a node in the last accepted commit, or null when that commit did not place it. */
  rect(node: bigint): DirectRect | null;
  /** The size of a node's content box (inside border and padding) in the last accepted commit, or null. */
  contentSize(node: bigint): { readonly width: number; readonly height: number } | null;
  /** The scroll offset and extent of a node in the last accepted commit, or null when that commit did not place it. */
  scrollInfo(node: bigint): DirectScrollInfo | null;
  /** The content box of a node in the last accepted commit, or null. */
  contentRect(node: bigint): DirectRect | null;
}

/** The scroll step a plain navigation key performs, or null for any other key; semantic events say `ArrowDown`, parser records `down`. A page or end jump glides. */
export function keyStep(
  key: string,
): { readonly step: ScrollStep; readonly smooth: boolean } | null {
  switch (key.toLowerCase().replace(/^arrow/u, "")) {
    case "up":
      return { step: ({ row }) => row - 1, smooth: false };
    case "down":
      return { step: ({ row }) => row + 1, smooth: false };
    case "pageup":
      return { step: ({ row, page }) => row - page, smooth: true };
    case "pagedown":
      return { step: ({ row, page }) => row + page, smooth: true };
    case "home":
      return { step: () => 0, smooth: true };
    case "end":
      return { step: ({ max }) => max, smooth: true };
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
  /** Animated jumps in flight, one per container. */
  readonly #glides = new Map<
    string,
    { from: number; to: number; startedAt: number; duration: number; last: number }
  >();
  /** Whether a step timer is already waiting. */
  #ticking = false;
  /** The last wheel report, for telling a notch from a stream. */
  #wheelAt: { at: number; direction: number } | null = null;
  readonly #reducedMotion: DirectScrollOptions["reducedMotion"];
  readonly #now: () => number;
  readonly #after: (tick: () => void, ms: number) => void;
  readonly #notchRows: number;
  readonly #animate: boolean;

  constructor(options: DirectScrollOptions) {
    this.#graph = options.graph;
    this.#scrollTo = options.scrollTo;
    this.#onScroll = options.onScroll;
    this.#reducedMotion = options.reducedMotion;
    const feel = options.feel;
    this.#now = feel?.now ?? (() => performance.now());
    this.#after = feel?.after ?? afterTimeout;
    this.#notchRows = feel?.notchRows ?? NOTCH_ROWS;
    this.#animate = feel?.animate ?? true;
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

  scroll(node: bigint, step: ScrollStep, smooth = false): boolean {
    const index = this.#lookup();
    const seen = new Set<string>();
    let at =
      index.get(String(node)) ?? (this.#recent === null ? undefined : index.get(this.#recent.node));
    const modal = this.#graph.topModal();
    // The owner chain is the native layout parentage; a repeated owner would loop forever.
    for (; at !== undefined && !seen.has(at.nativeNode); at = this.#owner(index, at)) {
      seen.add(at.nativeNode);
      if (this.#scrollOne(at, step, modal, smooth)) {
        this.#recent = { node: at.nativeNode, frames: 0 };
        return true;
      }
    }
    return false;
  }

  wheel(node: bigint, delta: number): boolean {
    const at = this.#now();
    const last = this.#wheelAt;
    this.#wheelAt = { at, direction: Math.sign(delta) };
    // No delta says how far a wheel turned: a report after a pause is a notch, a dense run is a precise stream.
    const notch =
      last === null || last.direction !== Math.sign(delta) || at - last.at >= NOTCH_GAP_MS;
    const rows = notch ? delta * this.#notchRows : delta;
    return this.scroll(node, ({ row }) => row + rows);
  }

  scrollContainer(node: bigint, row: number, smooth: boolean): boolean {
    const placement = this.#lookup().get(String(node));
    return (
      placement !== undefined &&
      this.#scrollOne(placement, () => row, this.#graph.topModal(), smooth)
    );
  }

  stop(node: bigint): void {
    this.#glides.delete(String(node));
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
    smooth: boolean,
  ): boolean {
    const max = Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
    if (max === 0) return false;
    const shown = this.#pending.get(placement.nativeNode)?.row ?? placement.scrollOffset.rows;
    const gliding = this.#glides.get(placement.nativeNode);
    // A glide in flight is what a further jump adds to; any other gesture takes over where it stands.
    const current = smooth ? (gliding?.to ?? shown) : shown;
    const row = Math.min(
      max,
      Math.max(0, step({ row: current, max, page: Math.max(1, placement.contentRect.height - 1) })),
    );
    if (row === current) return false;
    const instance = this.#target(placement);
    if (instance === null || this.#scrollTo === undefined || !reachable(instance, modal)) {
      return false;
    }
    this.#glides.delete(placement.nativeNode);
    if (
      smooth &&
      this.#animate &&
      this.#reducedMotion?.() !== true &&
      Math.abs(row - shown) >= MIN_GLIDE_ROWS
    ) {
      this.#glides.set(placement.nativeNode, {
        from: shown,
        to: row,
        startedAt: this.#now() - FRAME_MS,
        duration: Math.min(MAX_GLIDE_MS, MIN_GLIDE_MS + GLIDE_MS_PER_ROW * Math.abs(row - shown)),
        last: shown,
      });
      this.#advance();
      return true;
    }
    this.#apply(instance, placement, row);
    return true;
  }

  #apply(instance: DirectInstance, placement: NativeGeometryPlacement, row: number): void {
    this.#pending.set(placement.nativeNode, { row, frames: 0 });
    this.#scrollTo?.(instance, row);
    this.#onScroll?.(instance, row, placement);
  }

  /** One step of every glide, from the clock; the next step is scheduled while any is left. */
  #advance(): void {
    const at = this.#now();
    const index = this.#lookup();
    const modal = this.#graph.topModal();
    for (const [node, glide] of this.#glides) {
      const placement = index.get(node);
      const instance = placement === undefined ? null : this.#target(placement);
      if (placement === undefined || instance === null || !reachable(instance, modal)) {
        this.#glides.delete(node);
        continue;
      }
      const progress = Math.min(1, (at - glide.startedAt) / glide.duration);
      const row =
        progress >= 1
          ? glide.to
          : Math.round(glide.from + (glide.to - glide.from) * (1 - (1 - progress) ** 3));
      if (row !== glide.last) {
        glide.last = row;
        this.#apply(instance, placement, row);
      }
      if (progress >= 1) this.#glides.delete(node);
    }
    if (this.#glides.size === 0 || this.#ticking) return;
    this.#ticking = true;
    this.#after(() => {
      this.#ticking = false;
      this.#advance();
    }, FRAME_MS);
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
