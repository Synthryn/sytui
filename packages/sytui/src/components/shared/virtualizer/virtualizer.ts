import {
  Fragment,
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Collection, Key, Node } from "react-stately";
import { logEvent } from "../../../logging.ts";
import type { DirectHandle, LayoutEvent } from "../events.ts";
import type { ItemLayout } from "../collections/index.ts";
import {
  ListLayout,
  MAX_VIRTUAL_ROWS,
  OVERSCAN_PAGES,
  type ListLayoutOptions,
  type VirtualModel,
  type VirtualView,
} from "./layouts.ts";

/** The log event of a collection taller than {@link MAX_VIRTUAL_ROWS}. */
export const VIRTUAL_ROW_LIMIT_EVENT = "sytui.virtualizer.row-limit";

/** Rows mounted before the host has reported how tall the viewport is. */
const FIRST_FRAME_ROWS = 64;

/** A layout class as `Virtualizer` takes it: `ListLayout`, `TableLayout`, or your own subclass. */
export type VirtualizerLayoutClass = new (options?: ListLayoutOptions) => ListLayout;

export interface VirtualizerProps {
  /** The layout of the collections below. Default `ListLayout`. */
  layout?: VirtualizerLayoutClass;
  /** Options of `layout`, in cells (`rowHeight: 1`, `headingHeight: 1`, `padding: 0` by default). */
  layoutOptions?: ListLayoutOptions;
  children?: ReactNode;
}

interface VirtualizerSettings {
  readonly layout: VirtualizerLayoutClass;
  readonly layoutOptions: ListLayoutOptions | undefined;
}

/** What `Virtualizer` provides to the collection components below it; null renders every row. */
export const VirtualizerContext = createContext<VirtualizerSettings | null>(null);

/**
 * Turns the collections below into windowed ones: only the rows near the viewport are mounted,
 * the rest is spacer. Like React Aria's `Virtualizer` it renders nothing of its own.
 */
export function Virtualizer(props: VirtualizerProps): ReactElement {
  const { layout = ListLayout, layoutOptions, children } = props;
  const { rowHeight, headingHeight, padding } = layoutOptions ?? {};
  const settings = useMemo<VirtualizerSettings>(
    () => ({
      layout,
      layoutOptions: { rowHeight, headingHeight, padding },
    }),
    [layout, rowHeight, headingHeight, padding],
  );
  return createElement(VirtualizerContext.Provider, { value: settings }, children);
}

/** The settings of the enclosing `Virtualizer`, or null when rows are not windowed. */
export function useVirtualizerContext(): VirtualizerSettings | null {
  return useContext(VirtualizerContext);
}

export interface VirtualCollectionOptions<T> {
  collection: Collection<Node<T>>;
  /** The layout class and options; default the enclosing `Virtualizer`'s, else `ListLayout`. */
  layout?: VirtualizerLayoutClass;
  layoutOptions?: ListLayoutOptions;
  /** Keys that stay mounted outside the window: the focused row, a drag target. */
  persistedKeys?: Iterable<Key | null | undefined>;
}

interface VirtualScrollProps {
  /** Pass as `ref` of the scroll container (`overflow-y-auto`) the rows are children of. */
  readonly ref: (handle: DirectHandle | null) => void;
  /** Pass as `onLayoutChange` of the same element: the viewport and offset reach React here. */
  readonly onLayoutChange: (event: LayoutEvent) => void;
}

export interface VirtualCollection<T> {
  /** The views to render, in row order; give them to `VirtualRows`. */
  readonly views: readonly VirtualView<T>[];
  /** The geometry: `positionOf(key)`, `contentHeight`; also an `ItemLayout` for `ListKeyboardDelegate`. */
  readonly model: VirtualModel<T>;
  /** The same geometry as the keyboard delegate wants it (`getItemRect`, visible rect, content size). */
  readonly itemLayout: ItemLayout;
  readonly scrollProps: VirtualScrollProps;
  /** The first row of the viewport and its height, as React knows them (an optimistic scroll counts at once). */
  viewport(): { readonly row: number; readonly rows: number };
  /** Scrolls the viewport to start at `row` (clamped) and moves the mounted window in the same commit. */
  scrollToRow(row: number): void;
  /** Scrolls the least that shows the row of `key`; false when the key is not reachable. */
  readonly scrollToKey: (key: Key) => boolean;
}

interface Range {
  readonly start: number;
  readonly end: number;
  readonly rows: number;
}

/** The models that already warned about the row limit. */
const warned = new WeakSet<object>();

/**
 * The windowed view of one collection. The window follows the host (`onLayoutChange`) and is
 * widened by {@link OVERSCAN_PAGES} (half a page) each way, so React renders about once per half
 * page of scrolling, not once per row. Every mounted row costs the host a frame's tree work.
 */
export function useVirtualCollection<T>(
  options: VirtualCollectionOptions<T>,
): VirtualCollection<T> {
  const context = useVirtualizerContext();
  const LayoutClass = options.layout ?? context?.layout ?? ListLayout;
  const { rowHeight, headingHeight, padding } =
    options.layoutOptions ?? context?.layoutOptions ?? {};
  const { collection } = options;
  const lastModel = useRef<VirtualModel<T> | undefined>(undefined);
  const model = useMemo(() => {
    const next = new LayoutClass({ rowHeight, headingHeight, padding }).build(collection);
    if (lastModel.current !== undefined) next.visible = lastModel.current.visible;
    return next;
  }, [LayoutClass, rowHeight, headingHeight, padding, collection]);
  lastModel.current = model;
  const [range, setRange] = useState<Range>({ start: 0, end: FIRST_FRAME_ROWS, rows: 0 });
  const handle = useRef<DirectHandle | null>(null);
  const live = useRef(model);
  live.current = model;

  const follow = useCallback((top: number, rows: number): void => {
    live.current.visible = { top, rows };
    const margin = Math.ceil(rows * OVERSCAN_PAGES);
    setRange((previous) =>
      previous.rows === rows && previous.start <= top && previous.end >= top + rows
        ? previous
        : {
            start: Math.max(0, top - margin),
            end: top + rows + margin,
            rows,
          },
    );
  }, []);
  const scrollToRow = useCallback(
    (row: number): void => {
      const { rows } = live.current.visible;
      const target = Math.max(0, Math.min(Math.trunc(row), live.current.reachable - rows));
      handle.current?.scrollTo(target);
      follow(target, rows);
    },
    [follow],
  );
  /** A key asked for before the viewport was measured: the first layout scrolls to it. */
  const pendingKey = useRef<Key | null>(null);
  const scrollToKey = useCallback(
    (key: Key): boolean => {
      const position = live.current.positionOf(key);
      if (position === null) return false;
      const { top, rows } = live.current.visible;
      if (rows === 0) pendingKey.current = key;
      else if (position.y < top) scrollToRow(position.y);
      else if (position.y + position.height > top + rows) {
        scrollToRow(position.y + position.height - rows);
      }
      return true;
    },
    [scrollToRow],
  );
  const scrollProps = useMemo<VirtualScrollProps>(
    () => ({
      ref: (node) => {
        handle.current = node;
      },
      onLayoutChange: ({ contentRect, scrollOffset }) => {
        follow(scrollOffset.row, contentRect.height);
        const key = pendingKey.current;
        if (key === null || contentRect.height === 0) return;
        pendingKey.current = null;
        scrollToKey(key);
      },
    }),
    [follow, scrollToKey],
  );
  const viewport = useCallback(() => {
    const { top, rows } = live.current.visible;
    return { row: top, rows };
  }, []);

  if (model.contentHeight > MAX_VIRTUAL_ROWS && !warned.has(model)) {
    warned.add(model);
    logEvent("warn", VIRTUAL_ROW_LIMIT_EVENT, {
      rows: model.contentHeight,
      limit: MAX_VIRTUAL_ROWS,
    });
  }
  const views = model.views(range.start, range.end, options.persistedKeys ?? []);
  return { views, model, itemLayout: model, scrollProps, viewport, scrollToRow, scrollToKey };
}

/**
 * A windowed list's resolved host props: the author's `className` replaces the defaults, but the
 * host must scroll or the offset the window follows never moves and the rows around it stay blank.
 */
export function scrollable<P extends { className?: string | undefined }>(resolved: P): P {
  const { className } = resolved;
  if (className !== undefined && /(^|\s)overflow(-y)?-/.test(className)) return resolved;
  return { ...resolved, className: `${className ?? ""} overflow-y-auto`.trim() };
}

/**
 * An in-flow gap of exactly `rows` cells; `ch` is one cell at every cell size, `px`/`em` are not.
 * The size is part of the key: the engine scrolls before React moves the window, so a spacer that
 * shrinks under the viewport would anchor it and clamp the offset it holds. A resized spacer is a new node and anchors nothing.
 */
export function spacer(key: string, rows: number): ReactElement {
  return createElement("div", {
    key: `${key}:${rows}`,
    style: { height: `${rows}ch`, flexShrink: 0 },
  });
}

/** A style that makes an element exactly `rows` cells high inside a windowed list. */
export function cellHeight(rows: number): { readonly height: string; readonly flexShrink: 0 } {
  return { height: `${rows}ch`, flexShrink: 0 };
}

export interface VirtualRowsProps<T> {
  readonly virtual: VirtualCollection<T>;
  /**
   * Renders one mounted view. `children` is what a section contains (its mounted rows between
   * exact spacers; render it after the heading), else null. A view should be
   * `cellHeight(view.height)` high.
   */
  readonly renderItem: (view: VirtualView<T>, children: ReactNode) => ReactNode;
}

/**
 * The mounted views in flow, with a spacer of the exact cell height between views that are not
 * adjacent (before the first, around a persisted row, after the last), so the container scrolls
 * over the whole collection.
 */
export function VirtualRows<T>(props: VirtualRowsProps<T>): ReactElement {
  const { virtual, renderItem } = props;
  return createElement(
    Fragment,
    null,
    ...flow(virtual.views, 0, virtual.model.reachable, renderItem),
  );
}

/**
 * A spacer is keyed by the row it starts at: the native layout keeps the first visible child of a
 * scroll container fixed across commits, and a spacer under the viewport that moves its top would
 * drag the scroll offset with it. A moved spacer is a new node and anchors nothing.
 */
function flow<T>(
  views: readonly VirtualView<T>[],
  start: number,
  end: number,
  renderItem: VirtualRowsProps<T>["renderItem"],
): ReactNode[] {
  const out: ReactNode[] = [];
  let at = start;
  for (const view of views) {
    const key = String(view.key);
    if (view.y > at) out.push(spacer(`gap:${at}`, view.y - at));
    const children =
      view.node.type === "section"
        ? flow(view.children, view.y + view.headingRows, view.y + view.height, renderItem)
        : null;
    out.push(createElement(Fragment, { key }, renderItem(view, children)));
    at = view.y + view.height;
  }
  if (end > at) out.push(spacer(`gap:${at}`, end - at));
  return out;
}
