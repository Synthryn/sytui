import {
  createContext,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import type { DirectHandle, DirectWheelEvent } from "@synthryn/sytui";

function assignRef(ref: Ref<DirectHandle> | undefined, node: DirectHandle | null): void {
  if (typeof ref === "function") ref(node);
  else if (ref !== null && ref !== undefined) ref.current = node;
}

interface TrackPointer {
  readonly button: string;
  readonly localRow: number;
}

function dragOffset(top: number, travel: number, hidden: number): number | null {
  if (travel <= 0) return null;
  return Math.round((Math.max(0, Math.min(travel, top)) / travel) * hidden);
}

function Track({
  track,
  thumb,
  scrollId,
  dragging,
  pointer,
}: {
  readonly track: RefObject<DirectHandle | null>;
  readonly thumb: RefObject<DirectHandle | null>;
  readonly scrollId: string;
  readonly dragging: boolean;
  readonly pointer: {
    readonly onPointerDown: (event: TrackPointer) => void;
    readonly onPointerMove: (event: TrackPointer) => void;
    readonly onPointerEnd: () => void;
    readonly onWheel: (event: DirectWheelEvent) => void;
  };
}): ReactElement {
  const { onPointerDown, onPointerMove, onPointerEnd, onWheel } = pointer;
  return (
    <div
      className="flex flex-col w-2 shrink-0 items-end"
      aria-hidden
      {...{
        ref: track,
        onPointerDown,
        onPointerMove,
        onPointerUp: onPointerEnd,
        onPointerCancel: onPointerEnd,
        onWheel,
      }}
    >
      {/* The engine sizes and places the thumb from the scroll state of the view named `scrollId`. */}
      <div
        className={`${dragging ? "bg-foreground" : "bg-muted-foreground"} rounded-full w-1`}
        ref={thumb}
        scrollThumbFor={scrollId}
      />
    </div>
  );
}

function useSharedHandle(
  outer: Ref<DirectHandle> | undefined,
): readonly [RefObject<DirectHandle | null>, (node: DirectHandle | null) => void] {
  const panel = useRef<DirectHandle | null>(null);
  const attach = useCallback(
    (node: DirectHandle | null): void => {
      panel.current = node;
      assignRef(outer, node);
    },
    [outer],
  );
  return [panel, attach];
}

/** The panel's measured width in columns (`null` before its first layout); only a resize changes it, so a page switch renders once. */
export const PanelWidth = createContext<number | null>(null);

/**
 * A scrolling column with a draggable scrollbar. A change of `contentKey` or `visit` starts the
 * reader at the top. The engine places the thumb in the frame that moves the content, so scrolling
 * renders nothing here. `handle` is the scrolling element.
 */
export function ScrollPanel(props: {
  readonly className?: string;
  readonly contentKey?: string;
  readonly visit?: number;
  readonly handle?: Ref<DirectHandle>;
  readonly children: ReactNode;
}): ReactElement {
  const scrollId = useId();
  const [dragging, setDragging] = useState(false);
  const epoch = `${props.contentKey ?? ""}\u0000${String(props.visit ?? 0)}`;
  const [panel, attach] = useSharedHandle(props.handle);
  const track = useRef<DirectHandle | null>(null);
  const thumb = useRef<DirectHandle | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const grab = useRef<number | null>(null);
  const shownEpoch = useRef(epoch);
  // Back to the top without remounting, so the page keeps what was typed on it.
  useLayoutEffect(() => {
    if (shownEpoch.current === epoch) return;
    shownEpoch.current = epoch;
    panel.current?.scrollTo(0);
  }, [epoch, panel]);
  const measure = (): void => {
    const rect = panel.current?.getRect() ?? null;
    if (rect !== null && rect.width !== width) setWidth(rect.width);
  };
  const placed = (): { readonly top: number; readonly size: number } | null => {
    const bar = thumb.current?.getRect() ?? null;
    const lane = track.current?.getRect() ?? null;
    return bar === null || lane === null || bar.height === 0
      ? null
      : { top: bar.row - lane.row, size: bar.height };
  };
  const onPointerDown = (event: TrackPointer): void => {
    const bar = placed();
    const scroll = panel.current?.getScroll() ?? null;
    const viewport = panel.current?.getRect()?.height ?? 0;
    if (event.button !== "primary" || bar === null || scroll === null) return;
    if (event.localRow >= bar.top && event.localRow < bar.top + bar.size) {
      grab.current = event.localRow - bar.top;
      setDragging(true);
      return;
    }
    // A press on the track pages toward it, one page less a row of overlap, like a browser.
    const page = Math.max(1, viewport - 1);
    const to = scroll.offset.row + (event.localRow < bar.top ? -page : page);
    panel.current?.scrollTo(Math.max(0, Math.min(scroll.extent.height - viewport, to)), {
      smooth: true,
    });
  };
  const onPointerMove = (event: TrackPointer): void => {
    const bar = placed();
    const scroll = panel.current?.getScroll() ?? null;
    const viewport = track.current?.getRect()?.height ?? 0;
    if (grab.current === null || bar === null || scroll === null) return;
    const offset = dragOffset(
      event.localRow - grab.current,
      viewport - bar.size,
      scroll.extent.height - (panel.current?.getRect()?.height ?? 0),
    );
    if (offset !== null) panel.current?.scrollTo(offset);
  };
  const onWheel = (event: DirectWheelEvent): void => {
    if (panel.current !== null) event.scroll(panel.current);
  };
  const onPointerEnd = (): void => {
    if (grab.current === null) return;
    grab.current = null;
    setDragging(false);
  };
  return (
    <div className="flex flex-row flex-1 min-h-0">
      <div
        className={`flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto ${props.className ?? ""}`}
        scrollId={scrollId}
        {...{ ref: attach, onLayoutChange: measure }}
      >
        <PanelWidth.Provider value={width}>{props.children}</PanelWidth.Provider>
      </div>
      <Track
        track={track}
        thumb={thumb}
        scrollId={scrollId}
        dragging={dragging}
        pointer={{ onPointerDown, onPointerMove, onPointerEnd, onWheel }}
      />
    </div>
  );
}
