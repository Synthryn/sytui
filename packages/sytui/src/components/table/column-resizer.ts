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
import type { DirectHandle } from "../../react/index.ts";
import { useAscii } from "../../react/root-context.ts";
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
  /** Widens (or narrows) the column by `cells`, from the width last asked of it. */
  readonly step: (cells: number) => void;
}

export const ColumnResizeContext = createContext<ColumnResize | null>(null);

const COLUMN_RESIZER_CLASS_NAME =
  "ms-auto shrink-0 text-border data-[hovered]:text-foreground data-[resizing]:text-ring";

/**
 * The handle at the end of a column header: drag it to resize the column. With the header focused,
 * Shift+ArrowLeft and Shift+ArrowRight do the same a cell at a time. Pressing it does not sort.
 * A column with a `width` of its own stays at it; give `defaultWidth` or neither.
 */
export function ColumnResizer(props: ColumnResizerProps): ReactElement {
  const column = useContext(ColumnResizeContext);
  if (column === null) throw new Error("A <ColumnResizer> goes inside a <Column>.");
  const ascii = useAscii();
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
    children: props.children ?? createElement("span", { "aria-hidden": true }, ascii ? "|" : "│"),
    values: { isHovered, isResizing },
    defaultClassName: COLUMN_RESIZER_CLASS_NAME,
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...hoverProps,
      ...pressProps,
      // The table is one Tab stop; the keys resize from the focused header.
      focusable: false,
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

/** Cells a resized column keeps: its padding and the handle. Its `minWidth` can only ask for more. */
const MINIMUM_CELLS = 3;

/** The width limit in cells; a percentage is a share of a header row `row` cells wide. */
function limitCells(limit: unknown, row: number | null): number {
  if (typeof limit === "string" && limit.endsWith("%")) {
    return row === null ? Number.NaN : Math.round((Number.parseFloat(limit) / 100) * row);
  }
  return limit === undefined ? Number.NaN : Number(limit);
}

/** What holds a resized column: its `minWidth`, `maxWidth` and the header row's width. */
export interface ColumnLimits {
  readonly min: unknown;
  readonly max: unknown;
  readonly row: number | null;
  /** Cells the column can take with its handle still on the row. */
  readonly room: number | null;
}

/** The widths users gave columns, and the way to give one. */
export function useColumnWidths(
  onResize: ((widths: ReadonlyMap<Key, number>) => void) | undefined,
): {
  readonly widths: ReadonlyMap<Key, number>;
  /** The width last asked of `column`, also before the frame that shows it. */
  readonly widthOf: (column: Key) => number | undefined;
  readonly resize: (column: Key, cells: number, limits: ColumnLimits) => void;
} {
  const [widths, setWidths] = useState<ReadonlyMap<Key, number>>(() => new Map());
  // Two moves can arrive before a render.
  const latest = useRef(widths);
  const widthOf = useEvent((column: Key) => latest.current.get(column));
  const resize = useEvent((column: Key, cells: number, limits: ColumnLimits): void => {
    const least = limitCells(limits.min, limits.row);
    const most = limitCells(limits.max, limits.row);
    let next = Math.round(cells);
    if (!Number.isNaN(most)) next = Math.min(next, most);
    if (limits.room !== null) next = Math.min(next, limits.room);
    next = Math.max(MINIMUM_CELLS, Number.isNaN(least) ? 0 : least, next);
    if (latest.current.get(column) === next) return;
    latest.current = new Map(latest.current).set(column, next);
    setWidths(latest.current);
    onResize?.(latest.current);
  });
  return { widths, widthOf, resize };
}

const isResizer = (part: ReactNode): boolean => isValidElement(part) && part.type === ColumnResizer;

const RESIZE_STEPS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

/** How the header of one column is resized. */
export function columnResize(options: {
  readonly label: string;
  readonly handle: () => DirectHandle | null;
  readonly row: { readonly current: DirectHandle | null };
  /** The column has a `width` of its own, which it stays at. */
  readonly fixed: boolean;
  readonly asked: () => number | undefined;
  readonly min: unknown;
  readonly max: unknown;
  readonly resize: (cells: number, limits: ColumnLimits) => void;
  /** The columns run from right to left. */
  readonly rtl: boolean;
  /** The columns after this one: their cells and `minWidth`, as laid out. */
  readonly following: readonly { readonly cells: number; readonly minWidth: string | undefined }[];
}): ColumnResize {
  const width = (): number | null => options.handle()?.getRect()?.width ?? null;
  const resize = (cells: number): void => {
    const row = options.row.current?.getRect() ?? null;
    const own = options.handle()?.getRect() ?? null;
    let room: number | null = null;
    if (row !== null && own !== null) {
      const ahead = options.rtl
        ? own.column + own.width - row.column
        : row.column + row.width - own.column;
      room = options.following.reduce((left, { cells: fixed, minWidth }) => {
        const least = limitCells(minWidth?.replace(/ch$/u, ""), row.width) || 0;
        return left - Math.max(MINIMUM_CELLS, fixed, least);
      }, ahead);
    }
    options.resize(cells, { min: options.min, max: options.max, row: row?.width ?? null, room });
  };
  return {
    label: options.label,
    width,
    resize,
    step: (cells) => {
      const from = (options.fixed ? undefined : options.asked()) ?? width();
      if (from !== null) resize(from + cells);
    },
  };
}

/** What a header draws beside its resizers: the text gives way, however narrow the column. */
export function besideResizers(resizers: readonly ReactNode[], text: ReactNode): ReactNode {
  return resizers.length === 0
    ? text
    : createElement("div", { className: "flex min-w-0 flex-1 flex-row truncate" }, text);
}

/** The resizers among a header's children, and the keys that resize from the focused header. */
export function headerResizing(
  children: ReactNode,
  column: ColumnResize,
  direction: "ltr" | "rtl",
): {
  readonly resizers: readonly ReactNode[];
  /** The other children: what the header draws. */
  readonly label: readonly ReactNode[];
  readonly onKeyDown: (event: KeyboardEvent) => void;
} {
  const parts = Children.toArray(children);
  const resizers = parts.filter(isResizer);
  const label = parts.filter((part) => !isResizer(part));
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = RESIZE_STEPS[event.key];
    const resizes = step !== undefined && event.modifiers.includes("shift") && resizers.length > 0;
    if (!resizes) {
      event.continuePropagation();
      return;
    }
    event.preventDefault();
    column.step(direction === "rtl" ? -step : step);
  };
  return { resizers, label, onKeyDown };
}
