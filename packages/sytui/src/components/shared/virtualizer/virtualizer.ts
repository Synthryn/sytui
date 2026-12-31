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
import { logEvent } from "../../../core/logging.ts";
import type { DirectHandle, LayoutEvent } from "../events.ts";
import { useEvent } from "../utils.ts";
import type { ItemLayout } from "../collections/index.ts";
import {
  ListLayout,
  MAX_VIRTUAL_ROWS,
  LEAD_PAGES,
  LEAD_STEPS,
  MAX_LEAD_PAGES,
  OVERSCAN_PAGES,
  type ListLayoutOptions,
  Viewport,
  type VirtualModel,
  type VirtualView,
} from "./layouts.ts";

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

/** Windows the collections below. Like React Aria's `Virtualizer` it renders nothing of its own. */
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

export function useVirtualizerContext(): VirtualizerSettings | null {
  return useContext(VirtualizerContext);
}

export interface VirtualCollectionOptions<T> {
  collection: Collection<Node<T>>;
  /** The layout class and options; default the enclosing `Virtualizer`'s, else `ListLayout`. */
  layout?: VirtualizerLayoutClass;
  layoutOptions?: ListLayoutOptions;
  persistedKeys?: Iterable<Key | null | undefined>;
}

interface VirtualScrollProps {
  /** Pass as `ref` of the scroll container (`overflow-y-auto`) the rows are children of. */
  readonly ref: (handle: DirectHandle | null) => void;
  /** Pass as `onLayoutChange` of the same element: the viewport and offset reach React here. */
  readonly onLayoutChange: (event: LayoutEvent) => void;
}

export interface VirtualCollection<T> {
  readonly views: readonly VirtualView<T>[];
  readonly model: VirtualModel<T>;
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

const warned = new WeakSet<object>();

/** Half a page of overscan each way, more on the side the viewport is moving to. */
export function useVirtualCollection<T>(
  options: VirtualCollectionOptions<T>,
): VirtualCollection<T> {
  const context = useVirtualizerContext();
  const LayoutClass = options.layout ?? context?.layout ?? ListLayout;
  const { rowHeight, headingHeight, padding } =
    options.layoutOptions ?? context?.layoutOptions ?? {};
  const { collection } = options;
  // One viewport object outlives every model: a rebuilt model keeps the window the host reported.
  const [viewportRows] = useState(() => new Viewport());
  const model = useMemo(() => {
    const next = new LayoutClass({ rowHeight, headingHeight, padding }).build(collection);
    next.visible = viewportRows;
    return next;
  }, [LayoutClass, rowHeight, headingHeight, padding, collection, viewportRows]);
  const [range, setRange] = useState<Range>({ start: 0, end: FIRST_FRAME_ROWS, rows: 0 });
  const views = model.views(range.start, range.end, options.persistedKeys ?? []);
  const handle = useRef<DirectHandle | null>(null);

  const follow = useCallback(
    (top: number, rows: number, jump = false): void => {
      const moved = top - viewportRows.top;
      // A jump the app asked for says nothing about where the next report will be.
      const pace = jump ? 0 : moved;
      viewportRows.report(top, rows);
      const margin = Math.ceil(rows * OVERSCAN_PAGES);
      const lead = Math.min(
        Math.ceil(rows * MAX_LEAD_PAGES),
        Math.max(Math.ceil(rows * LEAD_PAGES), Math.abs(pace) * LEAD_STEPS),
      );
      // The window moves while it still holds the next step, before the viewport runs off it.
      const first = Math.max(0, top + Math.min(pace, 0));
      const last = top + rows + Math.max(pace, 0);
      setRange((previous) =>
        previous.rows === rows && previous.start <= first && previous.end >= last
          ? previous
          : {
              start: Math.max(0, top - (moved < 0 ? lead : margin)),
              end: top + rows + (moved > 0 ? lead : margin),
              rows,
            },
      );
    },
    [viewportRows],
  );
  const scrollToRow = useEvent((row: number): void => {
    const { rows } = viewportRows;
    const target = Math.max(0, Math.min(Math.trunc(row), model.reachable - rows));
    handle.current?.scrollTo(target);
    follow(target, rows, true);
  });
  /** A key asked for before the viewport was measured: the first layout scrolls to it. */
  const pendingKey = useRef<Key | null>(null);
  const scrollToKey = useEvent((key: Key): boolean => {
    const position = model.positionOf(key);
    if (position === null) return false;
    const { top, rows } = viewportRows;
    // A table's header sticks over the top rows of the viewport, so a row is revealed below it.
    const covered = views
      .filter((view) => view.node.type === "headerrow")
      .reduce((total, view) => total + view.height, 0);
    if (rows === 0) pendingKey.current = key;
    else if (position.y - covered < top) scrollToRow(position.y - covered);
    else if (position.y + position.height > top + rows) {
      scrollToRow(position.y + position.height - rows);
    }
    return true;
  });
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
    return { row: viewportRows.top, rows: viewportRows.rows };
  }, [viewportRows]);

  if (model.contentHeight > MAX_VIRTUAL_ROWS && !warned.has(model)) {
    warned.add(model);
    logEvent("warn", VIRTUAL_ROW_LIMIT_EVENT, {
      rows: model.contentHeight,
      limit: MAX_VIRTUAL_ROWS,
    });
  }
  return { views, model, itemLayout: model, scrollProps, viewport, scrollToRow, scrollToKey };
}

/** A class list whose own utilities scroll the rows of its element, under any variant. */
export const SCROLLS_ROWS = /(^|[\s:])overflow(-y)?-(auto|scroll)($|\s)/;

/**
 * A windowed list scrolls: neither a list's own clipping class nor an author's `className` may
 * stop the host scrolling, or rows around the window stay blank.
 */
export function scrollable<P extends { className?: string | undefined }>(resolved: P): P {
  const { className } = resolved;
  if (className !== undefined && SCROLLS_ROWS.test(className)) return resolved;
  return { ...resolved, className: `${className ?? ""} overflow-y-auto`.trim() };
}

/**
 * `lh` is one row at every cell size. The size is in the key because a spacer that shrinks under
 * the viewport would anchor the scroll and clamp the offset; a new node anchors nothing.
 */
export function spacer(key: string, rows: number): ReactElement {
  return createElement("div", {
    key: `${key}:${rows}`,
    style: { height: `${rows}lh`, flexShrink: 0 },
  });
}

export function cellHeight(rows: number): { readonly height: string; readonly flexShrink: 0 } {
  return { height: `${rows}lh`, flexShrink: 0 };
}

export interface VirtualRowsProps<T> {
  readonly virtual: VirtualCollection<T>;
  /** `children` is a section's mounted rows, else null. Make the view `cellHeight(view.height)` high. */
  readonly renderItem: (view: VirtualView<T>, children: ReactNode) => ReactNode;
}

/** Spacers stand in for unmounted rows, so the container scrolls over the whole collection. */
export function VirtualRows<T>(props: VirtualRowsProps<T>): ReactElement {
  const { virtual, renderItem } = props;
  return createElement(
    Fragment,
    null,
    ...flow(virtual.views, 0, virtual.model.reachable, renderItem),
  );
}

/** Spacers are keyed by start row: one that moved under the viewport would drag the scroll offset. */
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
