import type { ReactNode, Ref } from "react";
import type { Key } from "react-stately";

export const VIRTUAL_FEED_DEFAULTS = {
  overscan: 1,
  estimatedItemHeight: 4,
  initialItems: 24,
  initialPosition: "tail",
  followTail: true,
  // A bar, not a ring: on cells a ring is painted under the rows that fill the feed.
  className:
    "flex flex-col h-full w-full border-s-2 border-transparent data-[focus-visible]:border-ring",
} as const;

export type VirtualFeedAlign = "start" | "center" | "end" | "nearest";

export interface VirtualFeedVisibleRange {
  /** Index of the first item with a row in the viewport. */
  readonly first: number;
  /** Index of the last item with a row in the viewport. */
  readonly last: number;
}

export interface VirtualFeedHandle {
  /**
   * Mounts the newest items, scrolls to the end of the feed and keeps it in view while the items
   * there are still getting their heights. Any other scroll of the feed, or a press on it, ends that
   * at once, and the last of several requests made together counts.
   *
   * With `followTail` the feed then goes on following. With `followTail={false}` the jump is to the
   * item that is newest in the update it is asked in: the feed stays at the end of that item until
   * that end has not moved for one second, or for three seconds in all if it keeps growing. Items
   * that arrive after it do not move the feed.
   */
  jumpToTail(): void;
  /**
   * Scrolls item `index` into view, mounting its neighbourhood first when it is far away. The
   * `"end"` of the newest item is the end of the feed, as with `jumpToTail()`.
   */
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
  /** Items mounted before the viewport is measured, at least one. Default 24. */
  initialItems?: number;
  /** `"tail"` opens at the newest item, `"head"` at the oldest. Default `"tail"`. */
  initialPosition?: "head" | "tail";
  /** Keep following the tail while the viewport is at it. Scrolling away stops it, reaching the end again resumes it. When false only a jump moves the feed. Default true. */
  followTail?: boolean;
  /** The viewport reached or left the end of the newest item. */
  onTailChange?: (atTail: boolean) => void;
  /** The viewport left the tail: the cue for a "new messages" pill. */
  onLeaveTail?: () => void;
  /** The viewport came within one overscan page of the oldest item: load an older page and prepend it. */
  onStartReached?: () => void;
  /** The items in the viewport changed. */
  onVisibleRangeChange?: (range: VirtualFeedVisibleRange) => void;
  /** Utilities added to the default class of the scroll container; conflicting ones win. */
  className?: string;
  id?: string;
  "aria-label"?: string;
  ref?: Ref<VirtualFeedHandle>;
}
