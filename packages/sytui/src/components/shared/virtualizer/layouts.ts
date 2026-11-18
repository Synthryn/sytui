import type { Collection, Key, Node } from "react-stately";
import type { ItemLayout, Rect } from "../collections/index.ts";

/** The tallest content the native layout can hold, in rows (`MAX_LAYOUT_DIMENSION`). Rows past it are not reachable. */
export const MAX_VIRTUAL_ROWS = 32_768;

/** Pages mounted above and below the viewport: every mounted row adds to the work of each frame. */
export const OVERSCAN_PAGES = 0.5;

/** Sizes of a layout, in terminal cells. Whole numbers of at least 1 (padding at least 0). */
export interface ListLayoutOptions {
  /** Height of one item. Default 1. */
  rowHeight?: number | undefined;
  /** Height of a section's `Header` (and of a table's header row). Default 1. */
  headingHeight?: number | undefined;
  /** Empty rows before the first and after the last row. Default 0. */
  padding?: number | undefined;
}

type ResolvedLayoutOptions = { [K in keyof ListLayoutOptions]-?: number };

/** A mounted node: an item, a section with the rows of it that are mounted, or a table header row. */
export interface VirtualView<T = unknown> {
  readonly key: Key;
  readonly node: Node<T>;
  /** First row of the view in the whole content. */
  readonly y: number;
  /** Rows of the view (a section: heading plus all its items), cut at `MAX_VIRTUAL_ROWS`. */
  readonly height: number;
  /** Rows a section's heading takes before its items; 0 for everything else. */
  readonly headingRows: number;
  /** A section's mounted items in order; empty for everything else. */
  readonly children: readonly VirtualView<T>[];
}

const whole = (value: number | undefined, fallback: number, min: number): number =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.max(min, Math.trunc(value));

/** The viewport the host last reported; it outlives the models built while it scrolls. */
export class Viewport {
  top = 0;
  rows = 0;

  report(top: number, rows: number): void {
    this.top = top;
    this.rows = rows;
  }
}

/** The geometry of a collection under a layout: row positions in O(log n), the mounted window in O(window). */
export class VirtualModel<T = unknown> implements ItemLayout {
  /** First row past the last item, before the bottom padding. */
  readonly #starts: number[];
  readonly #top: readonly Node<T>[];
  readonly #kids: readonly (readonly Node<T>[] | null)[];
  readonly #leading: number;
  readonly #rowHeight: number;
  readonly #headingHeight: number;
  readonly #padding: number;
  readonly #collection: Collection<Node<T>>;
  /** The viewport as the owner knows it; `getVisibleRect` reports it. */
  visible = new Viewport();
  /** Rows of content, whatever the cap. */
  readonly contentHeight: number;
  /** Rows of content that can be reached. */
  readonly reachable: number;

  /**
   * `leading` nodes are always mounted and come before `rows` (a table's header rows). Nodes of
   * type `section` hold items as `childNodes`.
   */
  constructor(
    options: ResolvedLayoutOptions,
    collection: Collection<Node<T>>,
    leading: readonly Node<T>[],
    rows: readonly Node<T>[],
  ) {
    this.#collection = collection;
    this.#rowHeight = options.rowHeight;
    this.#headingHeight = options.headingHeight;
    this.#padding = options.padding;
    this.#leading = leading.length;
    this.#top = [...leading, ...rows];
    this.#kids = this.#top.map((node) => (node.type === "section" ? [...node.childNodes] : null));
    const starts = [this.#padding];
    let at = this.#padding;
    for (let index = 0; index < this.#top.length; index += 1) {
      at += this.#height(index);
      starts.push(at);
    }
    this.#starts = starts;
    this.contentHeight = at + this.#padding;
    this.reachable = Math.min(this.contentHeight, MAX_VIRTUAL_ROWS);
  }

  /** Rows of the heading of top entry `index` before its items. */
  #headingRows(index: number): number {
    const node = this.#top[index];
    if (index < this.#leading) return 0;
    return node?.type === "section" && node.rendered !== null && node.rendered !== undefined
      ? this.#headingHeight
      : 0;
  }

  #height(index: number): number {
    if (index < this.#leading) return this.#headingHeight;
    const kids = this.#kids[index];
    return kids === null || kids === undefined
      ? this.#rowHeight
      : this.#headingRows(index) + kids.length * this.#rowHeight;
  }

  /** The top entry that holds `row` (clamped to the first and last). */
  #entryAt(row: number): number {
    let low = 0;
    let high = this.#top.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((this.#starts[middle] ?? 0) <= row) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  /** Index into the top entries of a node that is one of them; -1 for anything else. */
  #topIndex(node: Node<T> | null): number {
    if (node === null) return -1;
    for (const candidate of [node.index + this.#leading, node.index]) {
      if (this.#top[candidate]?.key === node.key) return candidate;
    }
    return -1;
  }

  /** Where `key` sits: the top entry and, for an item of a section, its index in the section. */
  #locate(key: Key): { top: number; child: number | null } | null {
    const node = this.#collection.getItem(key);
    if (node === null) return null;
    const parent =
      node.parentKey === null || node.parentKey === undefined
        ? null
        : this.#collection.getItem(node.parentKey);
    if (parent?.type === "section") {
      const top = this.#topIndex(parent);
      // Item indexes count on through the sections of a collection: offset by the section's first.
      const child = node.index - (this.#kids[top]?.[0]?.index ?? 0);
      return top < 0 || this.#kids[top]?.[child]?.key !== node.key ? null : { top, child };
    }
    const top = this.#topIndex(node);
    return top < 0 ? null : { top, child: null };
  }

  /** The rows `key` takes (past `reachable` for a key beyond the cap); null when the key is not in the collection. */
  positionOf(key: Key): { readonly y: number; readonly height: number } | null {
    const at = this.#locate(key);
    if (at === null) return null;
    const start = this.#starts[at.top] ?? 0;
    return at.child === null
      ? { y: start, height: this.#height(at.top) }
      : {
          y: start + this.#headingRows(at.top) + at.child * this.#rowHeight,
          height: this.#rowHeight,
        };
  }

  getItemRect(key: Key): Rect | null {
    const position = this.positionOf(key);
    return position === null ? null : { x: 0, y: position.y, width: 0, height: position.height };
  }

  getVisibleRect(): Rect {
    return { x: 0, y: this.visible.top, width: 0, height: this.visible.rows };
  }

  getContentSize(): { width: number; height: number } {
    return { width: 0, height: this.reachable };
  }

  /**
   * The views that cover rows `[start, end)`, the always-mounted ones and those of `persisted`
   * keys (the focused row), in row order. Rows past the cap are left out.
   */
  views(start: number, end: number, persisted: Iterable<Key | null | undefined>): VirtualView<T>[] {
    const from = Math.max(0, start);
    const to = Math.min(end, this.reachable);
    const children = new Map<number, Set<number>>();
    const tops = new Set<number>();
    for (let index = 0; index < this.#leading; index += 1) tops.add(index);
    if (to > from && this.#top.length > 0) {
      const last = this.#entryAt(to - 1);
      for (let index = this.#entryAt(from); index <= last; index += 1) tops.add(index);
    }
    for (const key of persisted) {
      const at = key === null || key === undefined ? null : this.#locate(key);
      if (at === null) continue;
      tops.add(at.top);
      if (at.child !== null) {
        const set = children.get(at.top) ?? new Set<number>();
        set.add(at.child);
        children.set(at.top, set);
      }
    }
    const out: VirtualView<T>[] = [];
    for (const index of [...tops].toSorted((a, b) => a - b)) {
      const view = this.#view(index, from, to, children.get(index));
      if (view !== null) out.push(view);
    }
    return out;
  }

  #view(
    index: number,
    from: number,
    to: number,
    extra: ReadonlySet<number> | undefined,
  ): VirtualView<T> | null {
    const node = this.#top[index];
    const y = this.#starts[index] ?? 0;
    if (node === undefined || y >= this.reachable) return null;
    const height = Math.min(this.#height(index), this.reachable - y);
    const kids = this.#kids[index];
    const base = { key: node.key, node, y, height };
    if (kids === null || kids === undefined) return { ...base, headingRows: 0, children: [] };
    const headingRows = this.#headingRows(index);
    const first = y + headingRows;
    const picked = new Set(extra);
    const low = Math.max(0, Math.floor((from - first) / this.#rowHeight));
    const high = Math.min(
      kids.length,
      Math.ceil((Math.min(to, y + height) - first) / this.#rowHeight),
    );
    for (let child = low; child < high; child += 1) picked.add(child);
    const views: VirtualView<T>[] = [];
    for (const child of [...picked].toSorted((a, b) => a - b)) {
      const item = kids[child];
      const top = first + child * this.#rowHeight;
      if (item === undefined || top + this.#rowHeight > y + height) continue;
      views.push({
        key: item.key,
        node: item,
        y: top,
        height: this.#rowHeight,
        headingRows: 0,
        children: [],
      });
    }
    return { ...base, headingRows, children: views };
  }
}

/**
 * Fixed-height rows in cells: lists, menus, grid lists with one column, sections with a `Header`.
 * Like React Aria's `ListLayout` it is given to `Virtualizer` as `layout` with `layoutOptions`.
 */
export class ListLayout {
  protected readonly options: ResolvedLayoutOptions;

  constructor(options: ListLayoutOptions = {}) {
    this.options = {
      rowHeight: whole(options.rowHeight, 1, 1),
      headingHeight: whole(options.headingHeight, 1, 1),
      padding: whole(options.padding, 0, 0),
    };
  }

  /** The top-level nodes that are always mounted, before the rows. */
  protected leading<T>(_collection: Collection<Node<T>>): readonly Node<T>[] {
    return [];
  }

  /** The top-level nodes that are windowed. */
  protected rows<T>(collection: Collection<Node<T>>): readonly Node<T>[] {
    return [...collection];
  }

  /** The geometry of `collection`; O(n) once per collection, cheap to query afterwards. */
  build<T>(collection: Collection<Node<T>>): VirtualModel<T> {
    return new VirtualModel(
      this.options,
      collection,
      this.leading(collection),
      this.rows(collection),
    );
  }
}

/** What `TableLayout` reads: react-stately's table collection. */
interface TableShape<T> extends Collection<Node<T>> {
  readonly headerRows: readonly Node<T>[];
  readonly body: Node<T>;
}

function isTable<T>(collection: Collection<Node<T>>): collection is TableShape<T> {
  return "headerRows" in collection && "body" in collection;
}

function tableOf<T>(collection: Collection<Node<T>>): TableShape<T> {
  if (!isTable(collection))
    throw new TypeError("TableLayout needs a table collection (useTableState)");
  return collection;
}

/**
 * `ListLayout` for a table: the header rows (`headingHeight` each) stay mounted and the body rows
 * (`rowHeight`) are windowed below them, all in one scroll container.
 */
export class TableLayout extends ListLayout {
  protected override leading<T>(collection: Collection<Node<T>>): readonly Node<T>[] {
    return tableOf(collection).headerRows;
  }

  protected override rows<T>(collection: Collection<Node<T>>): readonly Node<T>[] {
    return [...tableOf(collection).body.childNodes];
  }
}
