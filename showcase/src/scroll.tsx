import { useRef, useState, type ReactElement, type ReactNode } from "react";
import type { DirectHandle } from "sytui";

/** Tailwind spacing units in one terminal row. */
const ROW = 4;

interface ScrollState {
  /** Rows scrolled past the top. */
  readonly offset: number;
  /** Rows of content. */
  readonly extent: number;
  /** Rows visible at once. */
  readonly viewport: number;
}

/**
 * Where the thumb sits in a track as tall as the viewport: it covers the share of the content
 * that is visible, at least one row, and reaches the last row exactly when the content does.
 */
export function thumbOf(
  scroll: ScrollState,
): { readonly top: number; readonly size: number } | null {
  const { offset, extent, viewport } = scroll;
  if (viewport <= 0 || extent <= viewport) return null;
  const size = Math.max(1, Math.round((viewport * viewport) / extent));
  const travel = viewport - size;
  const progress = Math.min(1, Math.max(0, offset / (extent - viewport)));
  return { top: Math.round(progress * travel), size };
}

/** A vertically scrolling column with a thumb at its right edge showing where the reader is. */
export function ScrollPanel(props: {
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  const [scroll, setScroll] = useState<ScrollState | null>(null);
  const panel = useRef<DirectHandle>(null);
  const measure = (): void => {
    const state = panel.current?.getScroll() ?? null;
    const rect = panel.current?.getRect() ?? null;
    if (state === null || rect === null) return;
    const next = { offset: state.offset.row, extent: state.extent.height, viewport: rect.height };
    setScroll((current) =>
      current !== null &&
      current.offset === next.offset &&
      current.extent === next.extent &&
      current.viewport === next.viewport
        ? current
        : next,
    );
  };
  const thumb = scroll === null ? null : thumbOf(scroll);
  return (
    <view className="flex flex-row flex-1 min-h-0">
      <view
        className={`flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto ${props.className ?? ""}`}
        {...{ ref: panel, onLayoutChange: measure }}
      >
        {props.children}
      </view>
      <view className="flex flex-col w-1 shrink-0" aria-hidden>
        {thumb === null ? null : (
          <view
            className={`bg-muted-foreground rounded-full w-1 mt-${thumb.top * ROW} h-${thumb.size * ROW}`}
          />
        )}
      </view>
    </view>
  );
}
