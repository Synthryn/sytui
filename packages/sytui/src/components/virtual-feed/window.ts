import type { Key } from "react-stately";

/**
 * The items a feed mounts: `[start, end)` of the item list. `anchorKey` names `items[start]` and
 * `count` is the list length both were last reconciled against, so a prepended page moves the
 * window with the items instead of onto different ones.
 */
export interface FeedWindow {
  readonly start: number;
  readonly end: number;
  readonly anchorKey: Key | undefined;
  readonly count: number;
}

/** The window over the last `size` items (the tail), or the first `size` (the head). */
export function edgeWindow<T>(
  items: readonly T[],
  getKey: (item: T, index: number) => Key,
  size: number,
  edge: "head" | "tail",
): FeedWindow {
  const count = items.length;
  const start = edge === "tail" ? Math.max(0, count - size) : 0;
  const end = edge === "tail" ? count : Math.min(count, size);
  return windowOf(items, getKey, start, end);
}

/** The window of `size` items around `index`, clamped to the list. */
export function windowAround<T>(
  items: readonly T[],
  getKey: (item: T, index: number) => Key,
  index: number,
  size: number,
): FeedWindow {
  const count = items.length;
  const start = Math.max(0, Math.min(index - (size >> 1), count - size));
  return windowOf(items, getKey, start, Math.min(count, start + size));
}

export function windowOf<T>(
  items: readonly T[],
  getKey: (item: T, index: number) => Key,
  start: number,
  end: number,
): FeedWindow {
  const first = items[start];
  return {
    start,
    end,
    anchorKey: first === undefined ? undefined : getKey(first, start),
    count: items.length,
  };
}

/**
 * The window after `items` changed. Appends leave it where it is, and a window that reached the old
 * tail keeps reaching the new one; a page prepended in front of the first mounted item shifts it
 * by the page; removing the anchor item clamps it. Returns `window` itself when nothing moved.
 */
export function reconcileWindow<T>(
  window: FeedWindow,
  items: readonly T[],
  getKey: (item: T, index: number) => Key,
): FeedWindow {
  const count = items.length;
  const first = items[window.start];
  const anchored =
    first !== undefined && window.anchorKey !== undefined
      ? getKey(first, window.start) === window.anchorKey
      : window.anchorKey === undefined;
  if (anchored && count === window.count) return window;
  let { start, end } = window;
  const followedTail = end >= window.count;
  if (!anchored) {
    const moved = findKey(items, getKey, window.anchorKey);
    if (moved >= 0) {
      end += moved - start;
      start = moved;
    }
  }
  if (followedTail) end = count;
  end = Math.min(count, end);
  start = Math.min(start, Math.max(0, end - 1));
  return windowOf(items, getKey, start, end);
}

function findKey<T>(
  items: readonly T[],
  getKey: (item: T, index: number) => Key,
  key: Key | undefined,
): number {
  if (key === undefined) return -1;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item !== undefined && getKey(item, index) === key) return index;
  }
  return -1;
}

/** What the host last reported about the scroll container and the mounted items, in rows. */
export interface FeedMeasure {
  /** Rows of the viewport. */
  readonly viewport: number;
  /** Rows scrolled past the top of the mounted content. */
  readonly offset: number;
  /** Rows of the mounted content. */
  readonly extent: number;
  /** The measured rows of each mounted item in order; null before the item has a placement. */
  readonly heights: readonly (number | null)[];
}

/**
 * The window that keeps `margin` rows of mounted content above and below the viewport: items are
 * added at an edge that is nearer than `margin` and dropped from one farther than twice it. The
 * host keeps the first visible item in place across both, so this never has to move the scroll
 * offset. Returns null when nothing changes.
 */
export function planWindow(
  window: FeedWindow,
  count: number,
  measure: FeedMeasure,
  margin: number,
  estimatedHeight: number,
): { readonly start: number; readonly end: number } | null {
  const { viewport, offset, extent, heights } = measure;
  if (viewport <= 0 || heights.length === 0) return null;
  const known = heights.filter((height): height is number => height !== null && height > 0);
  const average =
    known.length === 0
      ? Math.max(1, estimatedHeight)
      : Math.max(1, known.reduce((sum, height) => sum + height, 0) / known.length);
  let { start, end } = window;
  const above = offset;
  const below = Math.max(0, extent - offset - viewport);
  if (above < margin && start > 0)
    start = Math.max(0, start - Math.ceil((margin - above) / average));
  else if (above > 2 * margin) start += trimmable(heights, above, margin, false);
  if (below < margin && end < count)
    end = Math.min(count, end + Math.ceil((margin - below) / average));
  else if (below > 2 * margin) end -= trimmable(heights, below, margin, true);
  return start === window.start && end === window.end ? null : { start, end };
}

/** How many items from one edge can go while `margin` rows stay between the viewport and that edge. */
function trimmable(
  heights: readonly (number | null)[],
  gap: number,
  margin: number,
  fromEnd: boolean,
): number {
  let remaining = gap;
  let dropped = 0;
  for (let step = 0; step < heights.length - 1; step += 1) {
    const height = heights[fromEnd ? heights.length - 1 - step : step];
    if (height === null || height === undefined || remaining - height < margin) break;
    remaining -= height;
    dropped += 1;
  }
  return dropped;
}
