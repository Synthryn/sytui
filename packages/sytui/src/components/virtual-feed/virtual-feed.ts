import { useFocusRing } from "../shared/focus.ts";
import { watchHandlerProps } from "../../handler-errors.ts";
import { createElement, memo, useState, type ReactElement, type ReactNode } from "react";
import type { Key } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { cn } from "../../jsx/class-names.ts";
import { scrollable } from "../shared/virtualizer/index.ts";
import { VIRTUAL_FEED_DEFAULTS, type VirtualFeedProps } from "./types.ts";
import { useFeedHost } from "./use-feed-host.ts";
import { edgeWindow, reconcileWindow } from "./window.ts";

export { VIRTUAL_FEED_DEFAULTS } from "./types.ts";
export type {
  VirtualFeedAlign,
  VirtualFeedHandle,
  VirtualFeedProps,
  VirtualFeedVisibleRange,
} from "./types.ts";

interface FeedRowProps {
  readonly itemKey: Key;
  readonly register: (key: Key, handle: DirectHandle | null) => void;
  readonly onLayout: () => void;
  /** Renders the item; `item`, `index` and `renderItem` only decide whether it must. */
  readonly content: () => ReactNode;
  readonly item: unknown;
  readonly index: number;
  readonly renderItem: unknown;
}

function FeedRowView(props: FeedRowProps): ReactElement {
  const { itemKey, register, onLayout, content } = props;
  return createElement(
    "div",
    {
      className: "shrink-0",
      onLayoutChange: onLayout,
      ref: (handle: DirectHandle | null) => register(itemKey, handle),
    },
    content(),
  );
}

/** A row renders again only when its item, its place or the renderer changed, not on every window move. */
const FeedRow = memo(
  FeedRowView,
  (before, after) =>
    before.item === after.item &&
    before.index === after.index &&
    before.renderItem === after.renderItem &&
    before.itemKey === after.itemKey,
);

/**
 * A chat-style transcript of any length. Items keep their natural, content-measured height and may
 * grow while they stream; only the items near the viewport are mounted, and the scroll container
 * holds just those, so the feed has no row ceiling. The host keeps the first visible item where it
 * is while items above it change height, are prepended or are dropped, and follows the end only
 * while the viewport is at it.
 */
export function VirtualFeed<T>(given: VirtualFeedProps<T>): ReactElement {
  const props = watchHandlerProps(given);
  const {
    items,
    getKey,
    renderItem,
    overscan = VIRTUAL_FEED_DEFAULTS.overscan,
    estimatedItemHeight = VIRTUAL_FEED_DEFAULTS.estimatedItemHeight,
    initialPosition = VIRTUAL_FEED_DEFAULTS.initialPosition,
    followTail = VIRTUAL_FEED_DEFAULTS.followTail,
    ref,
  } = props;
  // With none there is nothing to measure, and the feed would never mount another.
  const initialItems = Math.max(1, props.initialItems ?? VIRTUAL_FEED_DEFAULTS.initialItems);
  const className = cn(VIRTUAL_FEED_DEFAULTS.className, props.className);
  const [win, setWin] = useState(() => edgeWindow(items, getKey, initialItems, initialPosition));
  const current = reconcileWindow(win, items, getKey);
  if (current !== win) setWin(current);
  const host = useFeedHost(
    props,
    {
      overscan,
      estimatedItemHeight,
      initialItems,
      followTail,
      startAtTail: initialPosition === "tail",
    },
    current,
    setWin,
    ref,
  );

  const { focusProps, isFocusVisible } = useFocusRing();

  const rows: ReactNode[] = [];
  for (let index = current.start; index < current.end; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    const key = getKey(item, index);
    rows.push(
      createElement(FeedRow, {
        key,
        item,
        index,
        itemKey: key,
        renderItem,
        content: () => renderItem(item, index),
        register: host.register,
        onLayout: host.request,
      }),
    );
  }
  return createElement(
    "div",
    {
      id: props.id,
      "aria-label": props["aria-label"],
      role: "feed",
      tabIndex: 0,
      className: scrollable({ className }).className,
      "data-focus-visible": isFocusVisible ? "true" : undefined,
      ...focusProps,
      // Only the newest item can be followed: a window short of it ends where its content does.
      followEnd: followTail && current.end >= items.length,
      ...host.rootProps,
    },
    ...rows,
  );
}
