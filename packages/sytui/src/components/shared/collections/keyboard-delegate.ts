import type { Collection, Key, Node } from "react-stately";

/** A rectangle in the units of its layout (terminal cells for rendered items). */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where items are, for layouts the key order alone cannot navigate: grids (rows of several
 * items) and page movement. A virtualizer layout satisfies it; so does `itemLayoutOf` for rendered items.
 */
export interface ItemLayout {
  getItemRect(key: Key): Rect | null;
  /** False for an item that can never be scrolled into view; keys never move to it. */
  isReachable?: (key: Key) => boolean;
  getVisibleRect?: () => Rect;
  getContentSize?: () => { width: number; height: number };
}

/** The navigation surface `useSelectableCollection` and `useTypeSelect` drive (react-stately's shape). */
export interface KeyboardDelegate {
  getKeyBelow?: (key: Key) => Key | null;
  getKeyAbove?: (key: Key) => Key | null;
  getKeyLeftOf?: (key: Key) => Key | null;
  getKeyRightOf?: (key: Key) => Key | null;
  getKeyPageBelow?: (key: Key) => Key | null;
  getKeyPageAbove?: (key: Key) => Key | null;
  getFirstKey?: (key?: Key | null, global?: boolean) => Key | null;
  getLastKey?: (key?: Key | null, global?: boolean) => Key | null;
  getKeyForSearch?: (search: string, fromKey?: Key | null) => Key | null;
}

export interface ListKeyboardDelegateOptions {
  collection: Collection<Node<unknown>>;
  disabledKeys?: ReadonlySet<Key> | undefined;
  /** `"all"` (default) skips disabled items; `"selection"` keeps them focusable. */
  disabledBehavior?: "all" | "selection" | undefined;
  /** `"vertical"` (default): items stack top to bottom. `"horizontal"`: left to right. */
  orientation?: "vertical" | "horizontal" | undefined;
  /** `"grid"`: items fill rows of several columns; needs `layout`. Default `"stack"`. */
  layout?: "stack" | "grid" | undefined;
  direction?: "ltr" | "rtl" | undefined;
  /** Item geometry: required for `"grid"`; with a visible rect it also sizes page movement. */
  itemLayout?: ItemLayout | undefined;
  /** Items per page when `itemLayout` has no visible rect (default 1). */
  getPageSize?: (() => number) | undefined;
  /** Typeahead matcher (`useCollator`); without one `getKeyForSearch` finds nothing. */
  collator?: Intl.Collator | undefined;
}

/**
 * Keyboard navigation over a collection of items and sections (react-aria's
 * `ListKeyboardDelegate`): sections and headers are crossed, disabled items skipped, and in a
 * vertical `"grid"` layout Up/Down stay in the column while Left/Right step through the key order.
 */
export class ListKeyboardDelegate implements KeyboardDelegate {
  readonly #collection: Collection<Node<unknown>>;
  readonly #disabledKeys: ReadonlySet<Key>;
  readonly #skipDisabled: boolean;
  readonly #orientation: "vertical" | "horizontal";
  readonly #layout: "stack" | "grid";
  readonly #direction: "ltr" | "rtl";
  readonly #itemLayout: ItemLayout | undefined;
  readonly #getPageSize: () => number;
  readonly #collator: Intl.Collator | undefined;

  constructor(options: ListKeyboardDelegateOptions) {
    this.#collection = options.collection;
    this.#disabledKeys = options.disabledKeys ?? new Set();
    this.#skipDisabled = (options.disabledBehavior ?? "all") === "all";
    this.#orientation = options.orientation ?? "vertical";
    this.#layout = options.layout ?? "stack";
    this.#direction = options.direction ?? "ltr";
    this.#itemLayout = options.itemLayout;
    this.#getPageSize = options.getPageSize ?? (() => 1);
    this.#collator = options.collator;
    if (this.#layout === "grid" && this.#itemLayout === undefined) {
      throw new Error('ListKeyboardDelegate layout "grid" needs an itemLayout');
    }
  }

  #isDisabled(node: Node<unknown>): boolean {
    const props: unknown = node.props;
    const own =
      typeof props === "object" && props !== null && Reflect.get(props, "isDisabled") === true;
    return this.#skipDisabled && (own || this.#disabledKeys.has(node.key));
  }

  /** `start` or the first enabled item after it along `step`. */
  #scan(start: Key | null, step: (key: Key) => Key | null): Key | null {
    let key = start;
    while (key !== null) {
      const node = this.#collection.getItem(key);
      const reachable = this.#itemLayout?.isReachable?.(key) ?? true;
      if (node?.type === "item" && reachable && !this.#isDisabled(node)) return key;
      key = step(key);
    }
    return null;
  }

  readonly #after = (key: Key): Key | null => this.#collection.getKeyAfter(key);
  readonly #before = (key: Key): Key | null => this.#collection.getKeyBefore(key);

  #next(key: Key): Key | null {
    return this.#scan(this.#after(key), this.#after);
  }

  #previous(key: Key): Key | null {
    return this.#scan(this.#before(key), this.#before);
  }

  #sideways(key: Key, forward: boolean): Key | null {
    return forward ? this.#next(key) : this.#previous(key);
  }

  /** Steps from `key` along `step` past every item for which `skip(origin, candidate)` holds. */
  #find(
    key: Key,
    step: (key: Key) => Key | null,
    skip: (origin: Rect, candidate: Rect) => boolean,
  ): Key | null {
    const origin = this.#itemLayout?.getItemRect(key) ?? null;
    if (origin === null) return null;
    let candidate = step(key);
    while (candidate !== null) {
      const rect = this.#itemLayout?.getItemRect(candidate) ?? null;
      if (rect === null || !skip(origin, rect)) break;
      candidate = step(candidate);
    }
    return candidate;
  }

  /** Whether every item stands on one line, where Up and Down have only neighbours to go to. */
  #oneRow(): boolean {
    const first = this.getFirstKey();
    const last = this.getLastKey();
    const top = first === null ? null : this.#itemLayout?.getItemRect(first);
    return top !== null && last !== null && this.#itemLayout?.getItemRect(last)?.y === top?.y;
  }

  getKeyBelow(key: Key): Key | null {
    if (this.#layout === "grid" && this.#orientation === "vertical") {
      if (this.#oneRow()) return this.#next(key);
      return this.#find(
        key,
        (from) => this.#next(from),
        (a, b) => a.y === b.y,
      );
    }
    return this.#next(key);
  }

  getKeyAbove(key: Key): Key | null {
    if (this.#layout === "grid" && this.#orientation === "vertical") {
      if (this.#oneRow()) return this.#previous(key);
      return this.#find(
        key,
        (from) => this.#previous(from),
        (a, b) => a.y === b.y,
      );
    }
    return this.#previous(key);
  }

  getKeyRightOf(key: Key): Key | null {
    return this.#horizontal(key, this.#direction === "ltr");
  }

  getKeyLeftOf(key: Key): Key | null {
    return this.#horizontal(key, this.#direction === "rtl");
  }

  #horizontal(key: Key, forward: boolean): Key | null {
    if (this.#layout === "grid") {
      return this.#orientation === "vertical"
        ? this.#sideways(key, forward)
        : this.#find(
            key,
            (from) => this.#sideways(from, forward),
            (a, b) => a.x === b.x,
          );
    }
    return this.#orientation === "horizontal" ? this.#sideways(key, forward) : null;
  }

  getFirstKey(): Key | null {
    return this.#scan(this.#collection.getFirstKey(), this.#after);
  }

  getLastKey(): Key | null {
    return this.#scan(this.#collection.getLastKey(), this.#before);
  }

  getKeyPageBelow(key: Key): Key | null {
    return this.#page(key, true);
  }

  getKeyPageAbove(key: Key): Key | null {
    return this.#page(key, false);
  }

  /**
   * One page from `key`: with item and visible rects (a virtualizer layout, or rendered items) the
   * last item that still starts within one viewport height; otherwise `getPageSize()` items.
   */
  #page(key: Key, below: boolean): Key | null {
    const step = (from: Key): Key | null =>
      below ? this.getKeyBelow(from) : this.getKeyAbove(from);
    const edge = below ? this.getLastKey() : this.getFirstKey();
    const layout = this.#itemLayout;
    const origin = layout?.getItemRect(key) ?? null;
    const visible = layout?.getVisibleRect?.();
    let target: Key | null = key;
    if (layout !== undefined && origin !== null && visible !== undefined) {
      const contentHeight = layout.getContentSize?.().height ?? Number.POSITIVE_INFINITY;
      const reach = below
        ? Math.min(contentHeight, origin.y - origin.height + visible.height)
        : Math.max(0, origin.y + origin.height - visible.height);
      let rect: Rect | null = origin;
      while (rect !== null && target !== null && (below ? rect.y < reach : rect.y > reach)) {
        target = step(target);
        rect = target === null ? null : layout.getItemRect(target);
      }
      return target ?? edge;
    }
    for (let moved = 0; moved < Math.max(1, this.#getPageSize()); moved += 1) {
      const next = step(target);
      if (next === null) break;
      target = next;
    }
    return target === key ? edge : target;
  }

  getKeyForSearch(search: string, fromKey?: Key | null): Key | null {
    const collator = this.#collator;
    if (collator === undefined) return null;
    let key = fromKey ?? this.getFirstKey();
    while (key !== null) {
      const node = this.#collection.getItem(key);
      if (
        node !== null &&
        node.textValue !== "" &&
        collator.compare(node.textValue.slice(0, search.length), search) === 0
      ) {
        return key;
      }
      key = this.#next(key);
    }
    return null;
  }
}
