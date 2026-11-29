import type { ReactNode, Ref } from "react";
import type { Key } from "react-stately";

/** The defaults of `VirtualFeed`'s tuning props; every one is a prop, none is fixed by the view. */
export const VIRTUAL_FEED_DEFAULTS = {
  /** Pages of content kept mounted above and below the viewport. */
  overscan: 1,
  /** Rows assumed for an item that has not been measured yet. */
  estimatedItemHeight: 4,
  /** Items mounted before the host has measured the viewport. */
  initialItems: 24,
  /** Whether the feed opens at its newest item. */
  initialPosition: "tail",
  /** Whether a feed at its tail keeps following it as items grow or arrive. */
  followTail: true,
  /** The class of the scroll container; a `className` replaces it. */
  className: "flex flex-col h-full w-full",
} as const;

export type VirtualFeedAlign = "start" | "center" | "end" | "nearest";

export interface VirtualFeedVisibleRange {
  /** Index of the first item with a row in the viewport. */
  readonly first: number;
  /** Index of the last item with a row in the viewport. */
  readonly last: number;
}

/** What `ref` of a `VirtualFeed` holds. */
export interface VirtualFeedHandle {
  /** Mounts the newest items and scrolls to the end of the feed, wherever it is now. */
  jumpToTail(): void;
  /** Scrolls item `index` into view, mounting its neighbourhood first when it is far away. */
  scrollToIndex(index: number, align?: VirtualFeedAlign): void;
  /**
   * Scrolls by `delta` rows (negative is up), or by `delta` viewport heights with `"viewport"`
   * (`0.5` is half a page). The layout clamps at the ends; the mounted window follows the move.
   */
  scrollBy(delta: number, unit?: "row" | "viewport"): void;
  /** Whether the viewport shows the end of the newest item, as of the last accepted frame. */
  isAtTail(): boolean;
}

export interface VirtualFeedProps<T> {
  /** The whole feed, oldest first. Prepend an older page, append new items; item objects may change as they stream. */
  items: readonly T[];
  /** A stable key of an item: it keeps its mounted element, its place in the viewport and its state. */
  getKey: (item: T, index: number) => Key;
  /** Renders one item at its natural height (wrapped text, cards); the feed measures it. */
  renderItem: (item: T, index: number) => ReactNode;
  /** Pages of content kept mounted above and below the viewport. Default 1. */
  overscan?: number;
  /** Rows assumed for an item that has not been laid out yet. Default 4. */
  estimatedItemHeight?: number;
  /** Items mounted before the viewport is measured. Default 24. */
  initialItems?: number;
  /** `"tail"` opens at the newest item, `"head"` at the oldest. Default `"tail"`. */
  initialPosition?: "head" | "tail";
  /** Keep following the tail while the viewport is at it. Scrolling away stops it, reaching the end again resumes it. Default true. */
  followTail?: boolean;
  /** The viewport reached or left the end of the newest item. */
  onTailChange?: (atTail: boolean) => void;
  /** The viewport left the tail: the cue for a "new messages" pill. */
  onLeaveTail?: () => void;
  /** The viewport came within one overscan page of the oldest item: load an older page and prepend it. */
  onStartReached?: () => void;
  /** The items in the viewport changed. */
  onVisibleRangeChange?: (range: VirtualFeedVisibleRange) => void;
  /** Replaces the default class of the scroll container. */
  className?: string;
  id?: string;
  "aria-label"?: string;
  ref?: Ref<VirtualFeedHandle>;
}
