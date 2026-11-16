import {
  createContext,
  useCallback,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import type { DirectHandle, DirectScrollEvent } from "sytui";

interface ScrollState {
  /** Rows scrolled past the top. */
  readonly offset: number;
  /** Rows of content. */
  readonly extent: number;
  /** Rows visible at once. */
  readonly viewport: number;
}

interface Thumb {
  readonly top: number;
  readonly size: number;
}

/**
 * Where the thumb sits in a track as tall as the viewport: it covers the share of the content
 * that is visible, at least one row, and reaches the last row exactly when the content does.
 */
export function thumbOf(scroll: ScrollState): Thumb | null {
  const { offset, extent, viewport } = scroll;
  if (viewport <= 0 || extent <= viewport) return null;
  const size = Math.max(1, Math.round((viewport * viewport) / extent));
  const travel = viewport - size;
  const progress = Math.min(1, Math.max(0, offset / (extent - viewport)));
  return { top: Math.round(progress * travel), size };
}

/** What the scrollbar track receives of a pointer: the pressed button and the row inside the track. */
interface TrackPointer {
  readonly button: string;
  readonly localRow: number;
}

/** The row the content is at when the thumb's top is dragged to `top`, or null while the thumb has no travel. */
function dragOffset(top: number, bar: Thumb, scroll: ScrollState): number | null {
  const travel = scroll.viewport - bar.size;
  if (travel <= 0) return null;
  return Math.round(
    (Math.max(0, Math.min(travel, top)) / travel) * (scroll.extent - scroll.viewport),
  );
}

/** The scrollbar's track at the right edge, two columns wide with the thumb in the right one: what presses and drags land on. */
function Track(props: {
  readonly thumb: Thumb | null;
  readonly dragging: boolean;
  readonly pointer: {
    readonly onPointerDown: (event: TrackPointer) => void;
    readonly onPointerMove: (event: TrackPointer) => void;
    readonly onPointerEnd: () => void;
  };
}): ReactElement {
  const { onPointerDown, onPointerMove, onPointerEnd } = props.pointer;
  const { thumb } = props;
  return (
    <view
      className="flex flex-col w-2 shrink-0 items-end"
      aria-hidden
      {...{
        onPointerDown,
        onPointerMove,
        onPointerUp: onPointerEnd,
        onPointerCancel: onPointerEnd,
      }}
    >
      {thumb === null ? null : (
        // Inline, not `mt-N h-N`: every new class token rebuilds the Tailwind sheet. 1rem is one row.
        <view
          className={`${props.dragging ? "bg-foreground" : "bg-muted-foreground"} rounded-full w-1`}
          style={{ marginTop: `${String(thumb.top)}rem`, height: `${String(thumb.size)}rem` }}
        />
      )}
    </view>
  );
}

/**
 * A vertically scrolling column with a scrollbar at its right edge, like a docs site: the thumb
 * shows where the reader is, can be dragged, and a press on the track above or below it pages
 * that way with a short glide. `contentKey` names the content and `visit` counts arrivals at it:
 * a change of either starts the reader at the top, like a new page of a docs site. On a return to
 * content measured before, the thumb is drawn in the same frame as the content rather than one
 * frame later. `handle` is the scrolling element, for scrolling it from elsewhere.
 */
/** A ref to the scrolling view that also hands the view to a caller's `outer` ref. */
function useSharedHandle(
  outer: Ref<DirectHandle> | undefined,
): readonly [RefObject<DirectHandle | null>, (node: DirectHandle | null) => void] {
  const panel = useRef<DirectHandle | null>(null);
  const attach = useCallback(
    (node: DirectHandle | null): void => {
      panel.current = node;
      if (typeof outer === "function") outer(node);
      else if (outer !== null && outer !== undefined) outer.current = node;
    },
    [outer],
  );
  return [panel, attach];
}

/** The panel's measured width in columns (`null` before its first layout); only a resize changes it, so a page switch renders once. */
export const PanelWidth = createContext<number | null>(null);

export function ScrollPanel(props: {
  readonly className?: string;
  readonly contentKey?: string;
  readonly visit?: number;
  readonly handle?: Ref<DirectHandle>;
  readonly children: ReactNode;
}): ReactElement {
  const [thumb, setThumb] = useState<Thumb | null>(null);
  const [dragging, setDragging] = useState(false);
  const epoch = `${props.contentKey ?? ""}\u0000${String(props.visit ?? 0)}`;
  const [shown, setShown] = useState(epoch);
  const [panel, attach] = useSharedHandle(props.handle);
  const measured = useRef<(ScrollState & { readonly width: number }) | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  /** Content rows per `contentKey` at the measured width and viewport. */
  const extents = useRef(new Map<string | undefined, number>());
  /** The row a wheel or key gesture asked for, until a measured frame shows it. */
  const requested = useRef<number | null>(null);
  /** The thumb last handed to state: a wheel notch that leaves it alone must not render at all. */
  const placed = useRef<Thumb | null>(null);
  /** Where in the thumb a drag took hold, while one is going. */
  const grab = useRef<number | null>(null);
  const place = (next: Thumb | null): void => {
    if (placed.current?.top === next?.top && placed.current?.size === next?.size) return;
    placed.current = next;
    setThumb(next);
  };
  if (shown !== epoch) {
    requested.current = null;
    setShown(epoch);
    const extent = extents.current.get(props.contentKey);
    const last = measured.current;
    if (last !== null && extent !== undefined) {
      place(thumbOf({ offset: 0, extent, viewport: last.viewport }));
    }
  }
  const measure = (): void => {
    const state = panel.current?.getScroll() ?? null;
    const rect = panel.current?.getRect() ?? null;
    if (state === null || rect === null) return;
    const last = measured.current;
    if (last?.width !== rect.width || last.viewport !== rect.height) extents.current.clear();
    // Frames still behind the gestures show an older row: the thumb stays where the gestures put it.
    const max = Math.max(0, state.extent.height - rect.height);
    const wanted = Math.min(requested.current ?? state.offset.row, max);
    if (wanted === state.offset.row) requested.current = null;
    const next = {
      offset: wanted,
      extent: state.extent.height,
      viewport: rect.height,
      width: rect.width,
    };
    measured.current = next;
    if (rect.width !== width) setWidth(rect.width);
    extents.current.set(props.contentKey, next.extent);
    place(thumbOf(next));
  };
  // The host reports a gesture before its frame, so the thumb moves in the frame that moves the content.
  const onScroll = ({ scrollOffset, scrollExtent, contentRect }: DirectScrollEvent): void => {
    requested.current = scrollOffset.row;
    place(
      thumbOf({
        offset: scrollOffset.row,
        extent: scrollExtent.height,
        viewport: contentRect.height,
      }),
    );
  };
  const onPointerDown = (event: TrackPointer): void => {
    const bar = placed.current;
    const last = measured.current;
    if (event.button !== "primary" || bar === null || last === null) return;
    if (event.localRow >= bar.top && event.localRow < bar.top + bar.size) {
      grab.current = event.localRow - bar.top;
      setDragging(true);
      return;
    }
    // A press on the track pages toward it, one page less a row of overlap, like a browser.
    const page = Math.max(1, last.viewport - 1);
    const from = requested.current ?? last.offset;
    const to = event.localRow < bar.top ? from - page : from + page;
    panel.current?.scrollTo(Math.max(0, Math.min(last.extent - last.viewport, to)), {
      smooth: true,
    });
  };
  const onPointerMove = (event: TrackPointer): void => {
    const bar = placed.current;
    const last = measured.current;
    const offset =
      grab.current === null || bar === null || last === null
        ? null
        : dragOffset(event.localRow - grab.current, bar, last);
    if (offset === null || last === null) return;
    panel.current?.scrollTo(offset);
    requested.current = offset;
    place(thumbOf({ offset, extent: last.extent, viewport: last.viewport }));
  };
  const onPointerEnd = (): void => {
    if (grab.current === null) return;
    grab.current = null;
    setDragging(false);
  };
  return (
    <view className="flex flex-row flex-1 min-h-0">
      <view
        key={epoch}
        className={`flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto ${props.className ?? ""}`}
        {...{ ref: attach, onLayoutChange: measure, onScroll }}
      >
        <PanelWidth.Provider value={width}>{props.children}</PanelWidth.Provider>
      </view>
      <Track
        thumb={thumb}
        dragging={dragging}
        pointer={{ onPointerDown, onPointerMove, onPointerEnd }}
      />
    </view>
  );
}
