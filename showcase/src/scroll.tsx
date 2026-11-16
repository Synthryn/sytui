import { useRef, useState, type ReactElement, type ReactNode } from "react";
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

/**
 * A vertically scrolling column with a thumb at its right edge showing where the reader is.
 * `contentKey` names the content and `visit` counts arrivals at it: a change of either starts the
 * reader at the top, like a new page of a docs site. On a return to content measured before, the
 * thumb is drawn in the same frame as the content rather than one frame later.
 */
export function ScrollPanel(props: {
  readonly className?: string;
  readonly contentKey?: string;
  readonly visit?: number;
  readonly children: ReactNode;
}): ReactElement {
  const [thumb, setThumb] = useState<Thumb | null>(null);
  const epoch = `${props.contentKey ?? ""}\u0000${String(props.visit ?? 0)}`;
  const [shown, setShown] = useState(epoch);
  const panel = useRef<DirectHandle>(null);
  const measured = useRef<(ScrollState & { readonly width: number }) | null>(null);
  /** Content rows per `contentKey` at the measured width and viewport. */
  const extents = useRef(new Map<string | undefined, number>());
  /** The row a wheel or key gesture asked for, until a measured frame shows it. */
  const requested = useRef<number | null>(null);
  /** The thumb last handed to state: a wheel notch that leaves it alone must not render at all. */
  const placed = useRef<Thumb | null>(null);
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
  return (
    <view className="flex flex-row flex-1 min-h-0">
      <view
        key={epoch}
        className={`flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto ${props.className ?? ""}`}
        {...{ ref: panel, onLayoutChange: measure, onScroll }}
      >
        {props.children}
      </view>
      <view className="flex flex-col w-1 shrink-0" aria-hidden>
        {thumb === null ? null : (
          // Inline, not `mt-N h-N`: every new class token rebuilds the Tailwind sheet. 1rem is one row.
          <view
            className="bg-muted-foreground rounded-full w-1"
            style={{ marginTop: `${String(thumb.top)}rem`, height: `${String(thumb.size)}rem` }}
          />
        )}
      </view>
    </view>
  );
}
