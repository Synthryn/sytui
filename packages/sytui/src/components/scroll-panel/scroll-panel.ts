import { forwardedAttributes } from "../shared/props-render.ts";
import {
  createContext,
  createElement,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { DirectHandle, DirectWheelEvent } from "../../react/index.ts";
import { useMergedRefs } from "../shared/utils.ts";
import { cn } from "../../jsx/class-names.ts";

interface TrackPointer {
  readonly button: string;
  readonly localRow: number;
}

interface TrackHandlers {
  readonly onPointerDown: (event: TrackPointer) => void;
  readonly onPointerMove: (event: TrackPointer) => void;
  readonly onPointerEnd: () => void;
  readonly onWheel: (event: DirectWheelEvent) => void;
}

function dragOffset(top: number, travel: number, hidden: number): number | null {
  if (travel <= 0) return null;
  return Math.round((Math.max(0, Math.min(travel, top)) / travel) * hidden);
}

function Track(
  props: TrackHandlers & {
    readonly lane: Ref<DirectHandle>;
    readonly thumb: Ref<DirectHandle>;
    readonly scrollId: string;
    readonly dragging: boolean;
  },
): ReactElement {
  const { lane, thumb, scrollId, dragging, onPointerDown, onPointerMove, onPointerEnd, onWheel } =
    props;
  return createElement(
    "div",
    {
      key: "track",
      className: "flex flex-col w-2 shrink-0 items-end",
      "aria-hidden": true,
      ref: lane,
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onWheel,
    },
    // The engine sizes and places the thumb from the scroll state of the view named `scrollId`.
    createElement("div", {
      // Quieter than the content it scrolls; it brightens while it is held.
      className: `${dragging ? "bg-muted-foreground" : "bg-border"} rounded-full w-1`,
      ref: thumb,
      scrollThumbFor: scrollId,
    }),
  );
}

const WidthContext = createContext<number | null>(null);

/**
 * The width in columns of the enclosing `ScrollPanel`'s content, `null` before its first layout
 * and outside one. Only a resize changes it, so a change of content renders once.
 */
export function useScrollPanelWidth(): number | null {
  return useContext(WidthContext);
}

export interface ScrollPanelProps {
  id?: string;
  /** Adds to the classes of the scrolling column. */
  className?: string;
  /** A change starts the reader at the top, without remounting the content. */
  contentKey?: string;
  /** Like `contentKey`, for showing the same content again. */
  visit?: number;
  /**
   * Focuses the panel when it appears and makes it a tab stop: the arrows, PageUp, PageDown,
   * Home, End and Space then scroll it.
   */
  autoFocus?: boolean;
  /** The scrolling element. */
  ref?: Ref<DirectHandle>;
  children?: ReactNode;
}

/**
 * A scrolling column with a draggable scrollbar; a press beside the thumb pages toward it. The
 * engine places the thumb in the frame that moves the content, so scrolling renders nothing here.
 */
export function ScrollPanel(props: ScrollPanelProps): ReactElement {
  const { ref: outer, className, contentKey, visit, autoFocus, children } = props;
  const scrollId = useId();
  /** Rows from the thumb's top to the pointer while it is dragged, `null` otherwise. */
  const [grab, setGrab] = useState<number | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  // Handles are state, not refs: the handlers below are built during render.
  const [panel, setPanel] = useState<DirectHandle | null>(null);
  const [lane, setLane] = useState<DirectHandle | null>(null);
  const [thumb, setThumb] = useState<DirectHandle | null>(null);
  const attach = useMergedRefs(setPanel, outer);
  const epoch = `${contentKey ?? ""}\u0000${String(visit ?? 0)}`;
  const shownEpoch = useRef(epoch);
  // Back to the top without remounting, so the page keeps what was typed on it.
  useLayoutEffect(() => {
    if (shownEpoch.current === epoch) return;
    shownEpoch.current = epoch;
    panel?.scrollTo(0);
  }, [epoch, panel]);
  const measure = (): void => {
    const rect = panel?.getRect() ?? null;
    if (rect !== null && rect.width !== width) setWidth(rect.width);
  };
  const placed = (): { readonly top: number; readonly size: number } | null => {
    const bar = thumb?.getRect() ?? null;
    const around = lane?.getRect() ?? null;
    return bar === null || around === null || bar.height === 0
      ? null
      : { top: bar.row - around.row, size: bar.height };
  };
  const onPointerDown = (event: TrackPointer): void => {
    const bar = placed();
    const scroll = panel?.getScroll() ?? null;
    const viewport = panel?.getRect()?.height ?? 0;
    if (event.button !== "primary" || bar === null || scroll === null) return;
    if (event.localRow >= bar.top && event.localRow < bar.top + bar.size) {
      setGrab(event.localRow - bar.top);
      return;
    }
    // A press on the track pages toward it, one page less a row of overlap, like a browser.
    const page = Math.max(1, viewport - 1);
    const to = scroll.offset.row + (event.localRow < bar.top ? -page : page);
    panel?.scrollTo(Math.max(0, Math.min(scroll.extent.height - viewport, to)), { smooth: true });
  };
  const onPointerMove = (event: TrackPointer): void => {
    const bar = placed();
    const scroll = panel?.getScroll() ?? null;
    const viewport = lane?.getRect()?.height ?? 0;
    if (grab === null || bar === null || scroll === null) return;
    const offset = dragOffset(
      event.localRow - grab,
      viewport - bar.size,
      scroll.extent.height - (panel?.getRect()?.height ?? 0),
    );
    if (offset !== null) panel?.scrollTo(offset);
  };
  const onWheel = (event: DirectWheelEvent): void => {
    if (panel !== null) event.scroll(panel);
  };
  const onPointerEnd = (): void => setGrab(null);
  return createElement(
    "div",
    { className: "flex flex-row flex-1 min-h-0" },
    createElement(
      "div",
      {
        ...forwardedAttributes(props),
        id: props.id,
        key: "scroller",
        className: cn("flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto", className),
        scrollId,
        ...(autoFocus === true ? { autoFocus, tabIndex: 0 } : {}),
        ref: attach,
        onLayoutChange: measure,
      },
      createElement(WidthContext.Provider, { value: width }, children),
    ),
    createElement(Track, {
      lane: setLane,
      thumb: setThumb,
      scrollId,
      dragging: grab !== null,
      onPointerDown,
      onPointerMove,
      onPointerEnd,
      onWheel,
    }),
  );
}
