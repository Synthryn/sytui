import {
  Children,
  createContext,
  createElement,
  isValidElement,
  useContext,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Key } from "react-stately";
import { useAsciiOnly } from "../../react/root-context.ts";
import type { KeyboardEvent, PointerEvent } from "../shared/events.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import { useEvent } from "../shared/utils.ts";
import { usePress } from "../shared/press.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";

export interface ColumnResizerRenderProps extends RenderValues {
  isHovered: boolean;
  isResizing: boolean;
}

export interface ColumnResizerProps extends RenderProps<ColumnResizerRenderProps> {
  "aria-label"?: string;
}

/** What a `ColumnResizer` reads from the header it is in. */
export interface ColumnResize {
  /** The header's text, which names the handle. */
  readonly label: string;
  /** The column's width in cells now; null before it is laid out. */
  readonly width: () => number | null;
  readonly resize: (cells: number) => void;
}

export const ColumnResizeContext = createContext<ColumnResize | null>(null);

const COLUMN_RESIZER_CLASS_NAME =
  "ml-auto shrink-0 text-border data-[hovered]:text-foreground data-[resizing]:text-ring";

/**
 * The handle at the end of a column header: drag it to resize the column. With the header focused,
 * Shift+ArrowLeft and Shift+ArrowRight do the same a cell at a time. Pressing it does not sort.
 * A column with a `width` of its own stays at it; give `defaultWidth` or neither.
 */
export function ColumnResizer(props: ColumnResizerProps): ReactElement {
  const column = useContext(ColumnResizeContext);
  if (column === null) throw new Error("A <ColumnResizer> goes inside a <Column>.");
  const ascii = useAsciiOnly();
  const { direction } = useLocale();
  const drag = useRef<{ readonly column: number; readonly width: number } | null>(null);
  const [isResizing, setResizing] = useState(false);
  const { hoverProps, isHovered } = useHover({});
  // Claims the press, so the header under the handle does not sort.
  const { pressProps } = usePress({});
  const onPointerDown = useEvent((event: PointerEvent): void => {
    const width = column.width();
    if (event.button !== "primary" || width === null) return;
    drag.current = { column: event.column, width };
    setResizing(true);
  });
  const onPointerMove = useEvent((event: PointerEvent): void => {
    const from = drag.current;
    if (from === null) return;
    const moved = event.column - from.column;
    column.resize(from.width + (direction === "rtl" ? -moved : moved));
  });
  const onPointerEnd = useEvent((): void => {
    drag.current = null;
    setResizing(false);
  });
  const resolved = useRenderProps({
    ...props,
    children: props.children ?? (ascii ? "|" : "│"),
    values: { isHovered, isResizing },
    defaultClassName: COLUMN_RESIZER_CLASS_NAME,
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...hoverProps,
      ...pressProps,
      ...resolved,
      role: "separator",
      "aria-orientation": "vertical",
      "aria-label": props["aria-label"] ?? column.label,
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
    }),
  );
}

/** Cells a resized column keeps at the least, unless its `minWidth` says more or less. */
const MINIMUM_CELLS = 3;

/** The widths users gave columns, and the way to give one. */
export function useColumnWidths(
  onResize: ((widths: ReadonlyMap<Key, number>) => void) | undefined,
): {
  readonly widths: ReadonlyMap<Key, number>;
  readonly resize: (column: Key, cells: number, min: unknown, max: unknown) => void;
} {
  const [widths, setWidths] = useState<ReadonlyMap<Key, number>>(() => new Map());
  // Two moves can arrive before a render.
  const latest = useRef(widths);
  const resize = useEvent((column: Key, cells: number, min: unknown, max: unknown): void => {
    // A percentage is not known in cells here; the layout holds the column to it.
    const least = Number(min ?? MINIMUM_CELLS);
    const most = Number(max ?? Number.POSITIVE_INFINITY);
    let next = Math.max(Number.isNaN(least) ? MINIMUM_CELLS : least, Math.round(cells));
    if (!Number.isNaN(most)) next = Math.min(next, most);
    if (latest.current.get(column) === next) return;
    latest.current = new Map(latest.current).set(column, next);
    setWidths(latest.current);
    onResize?.(latest.current);
  });
  return { widths, resize };
}

const RESIZE_STEPS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

/** The resizers among a header's children, and the keys that resize from the focused header. */
export function headerResizing(
  children: ReactNode,
  column: ColumnResize,
  direction: "ltr" | "rtl",
): {
  readonly resizers: readonly ReactNode[];
  readonly onKeyDown: (event: KeyboardEvent) => void;
} {
  const resizers = Children.toArray(children).filter(
    (part) => isValidElement(part) && part.type === ColumnResizer,
  );
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = RESIZE_STEPS[event.key];
    const width = column.width();
    const resizes = step !== undefined && event.modifiers.includes("shift") && resizers.length > 0;
    if (!resizes || width === null) {
      event.continuePropagation();
      return;
    }
    event.preventDefault();
    column.resize(width + (direction === "rtl" ? -step : step));
  };
  return { resizers, onKeyDown };
}
