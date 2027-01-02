import { startInterval } from "../../../runtime/timers.ts";
import { watchHandlerProps } from "../../../handler-errors.ts";
import { at } from "../../../runtime/indexed.ts";
import * as React from "react";
import { createElement, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { Key } from "react-stately";
import {
  focusHostOf,
  instanceOfHandle,
  isReachable,
  pointerInside,
  pointerPlace,
  pointOf,
  type DirectHandle,
  type DirectRect,
  type DirectKeyObservation,
  type PointerPoint,
} from "../../../react/index.ts";
import type { KeyboardEvent, PointerEvent } from "../events.ts";
import { defineStrings } from "../strings.ts";
import type { CollectionSelectionManager } from "../collections/index.ts";
import { FocusHostContext } from "../../../direct-focus.ts";
import { dragsOf, type DragMode, type DragState, type Session } from "./drag-state.ts";
import { CollectionDndContext } from "./context.ts";
import { DropIndicator } from "./drop-indicator.ts";
import { pickTarget } from "./pick-target.ts";
import type {
  DragAndDropHooks,
  DragAndDropOptions,
  DragItem,
  DropTarget,
  ItemDropTarget,
} from "./types.ts";

const dndString = defineStrings("dragAndDrop", {
  en: {
    drag: "Drag {item}",
    start: "Started dragging {item}.",
    startKeyboard:
      "Started dragging {item}. Press Arrow Up or Arrow Down to choose a drop target, Enter to drop, Escape to cancel.",
    before: "Insert before {item}",
    after: "Insert after {item}",
    on: "Drop on {item}",
    root: "Drop on {item}",
    dropHere: "Drop here",
    dropped: "Dropped {item}.",
    cancelled: "Drag cancelled.",
    items: "{count} items",
  },
  de: {
    drag: "{item} ziehen",
    start: "{item} wird gezogen.",
    startKeyboard:
      "{item} wird gezogen. Mit Pfeil nach oben oder unten ein Ziel wählen, mit der Eingabetaste ablegen, mit Escape abbrechen.",
    before: "Vor {item} einfügen",
    after: "Nach {item} einfügen",
    on: "Auf {item} ablegen",
    root: "Auf {item} ablegen",
    dropHere: "Hier ablegen",
    dropped: "{item} abgelegt.",
    cancelled: "Ziehen abgebrochen.",
    items: "{count} Elemente",
  },
  ja: {
    drag: "{item}をドラッグ",
    start: "{item}のドラッグを開始しました。",
    startKeyboard:
      "{item}のドラッグを開始しました。上下の矢印キーでドロップ先を選び、Enterで確定、Escapeで取り消します。",
    before: "{item}の前に挿入",
    after: "{item}の後に挿入",
    on: "{item}にドロップ",
    root: "{item}にドロップ",
    dropHere: "ここにドロップ",
    dropped: "{item}をドロップしました。",
    cancelled: "ドラッグを取り消しました。",
    items: "{count}件",
  },
  he: {
    drag: "גרירת {item}",
    start: "התחלת גרירה של {item}.",
    startKeyboard:
      "התחלת גרירה של {item}. לחצו על חץ למעלה או למטה לבחירת יעד, Enter להצבה, Escape לביטול.",
    before: "הוספה לפני {item}",
    after: "הוספה אחרי {item}",
    on: "הצבה על {item}",
    root: "הצבה על {item}",
    dropHere: "שחרר כאן",
    dropped: "{item} הוצב.",
    cancelled: "הגרירה בוטלה.",
    items: "{count} פריטים",
  },
});

/** What a collection tells the drag and drop layer about itself. */
export interface DndAdapter {
  hooks: DragAndDropHooks | undefined;
  /** The keys of the rendered items in order. */
  keys(): readonly Key[];
  handleOf(key: Key): DirectHandle | undefined;
  /** A windowed list: scrolls until the item `key`, which may not be mounted, is in view. */
  scrollToKey: ((key: Key) => void) | undefined;
  /** Rows at the top of the root that items scroll under: a table's sticky header. */
  coveredRows(): number;
  root(): DirectHandle | null;
  textOf(key: Key): string;
  isDisabled(key: Key): boolean;
  /** The item `key` is nested in, or null. */
  parentOf(key: Key): Key | null;
  manager: CollectionSelectionManager;
  orientation: "vertical" | "horizontal";
  /** The collection's name, for announcing a drop on it. */
  label: string;
  /** Enter runs an action on the item `key`, so it cannot also start a drag. */
  hasAction(key: Key): boolean;
  locale: string;
  direction: "ltr" | "rtl";
}

const EDGE_SCROLL_MS = 100;
/** The leading columns of a one or two row item that insert beside it when it also takes a drop. */
const INSERT_COLUMNS = 4;

const sameTarget = (a: DropTarget, b: DropTarget): boolean =>
  a.type === "root"
    ? b.type === "root"
    : b.type === "item" && a.key === b.key && a.dropPosition === b.dropPosition;

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replaceAll(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

/** Where on a hovered item the pointer is, in cells from its start. */
interface ItemHit {
  readonly key: Key;
  readonly inner: number;
  readonly extent: number;
  readonly column: number;
  readonly vertical: boolean;
}

/** The drop the pointer means on one item: before it, on it or after it. */
function dropWithin(
  hit: ItemHit,
  find: (key: Key, dropPosition: ItemDropTarget["dropPosition"]) => DropTarget | null,
  after: () => DropTarget | null,
): DropTarget | null {
  const { inner, extent } = hit;
  const hasOn = find(hit.key, "on") !== null;
  if (hasOn && extent >= 3) {
    if (inner < 1) return find(hit.key, "before");
    if (inner >= extent - 1) return after();
    return find(hit.key, "on");
  }
  const before = find(hit.key, "before");
  if (hasOn && before === null) return find(hit.key, "on");
  // Too short for three zones: the leading columns insert beside it, the rest drops on it.
  if (hasOn && hit.vertical && hit.column >= INSERT_COLUMNS) return find(hit.key, "on");
  return inner < extent / 2 ? before : after();
}

/** The drag and drop state of one collection: its items' drag props, drop targets and what it renders while a drag is under way. */
export class CollectionDnd {
  adapter: DndAdapter;
  /** The drag of the app the collection is in. */
  readonly drags: DragState;
  /** The shown drop indicator, so hit testing can discount the row it adds. */
  readonly indicatorRef: { current: DirectHandle | null } = { current: null };
  /** The press that may become a pointer drag. */
  #pending: { key: Key; column: number; row: number } | null = null;

  constructor(adapter: DndAdapter, drags: DragState) {
    this.adapter = adapter;
    this.drags = drags;
  }

  get options(): DragAndDropOptions {
    return watchHandlerProps(this.adapter.hooks?.options ?? {});
  }

  get enabled(): boolean {
    return this.adapter.hooks !== undefined && this.options.isDisabled !== true;
  }

  /** Whether `key` can start a drag. */
  canDrag(key: Key): boolean {
    return this.enabled && this.options.getItems !== undefined && !this.adapter.isDisabled(key);
  }

  /** What the collection's render depends on: it re-renders when this changes. */
  signature(): string {
    const s = this.drags.session;
    const host = s === null ? null : (s.over?.dnd ?? s.source);
    return JSON.stringify([
      s !== null,
      s?.source === this ? [...s.keys] : null,
      s?.over?.dnd === this ? s.over.target : null,
      s?.mode === "pointer" && host === this ? [s.point.column, s.point.row] : null,
      this.drags.announcement?.owner === this ? this.drags.announcement.text : null,
    ]);
  }

  /** Whether `key` is being dragged. */
  isDragging(key: Key): boolean {
    return this.drags.session?.source === this && this.drags.session.keys.has(key);
  }

  /** The drop target `key` is, when the drop would land on it. */
  isDropOn(key: Key): boolean {
    const over = this.drags.session?.over;
    return (
      over?.dnd === this &&
      over.target.type === "item" &&
      over.target.key === key &&
      over.target.dropPosition === "on"
    );
  }

  /** The target the drag is over in this collection. */
  get target(): DropTarget | null {
    return this.drags.session?.over?.dnd === this ? this.drags.session.over.target : null;
  }

  /** The text of the polite status the collection announces drags with. */
  get announcement(): string {
    return this.drags.announcement?.owner === this ? this.drags.announcement.text : "";
  }

  /** Whether this collection hosts the pointer drag preview, and where the pointer is. */
  get previewPoint(): { column: number; row: number } | null {
    const s = this.drags.session;
    if (s === null || s.mode !== "pointer" || (s.over?.dnd ?? s.source) !== this) return null;
    return s.point;
  }

  get previewItems(): readonly DragItem[] {
    return this.drags.session?.items ?? [];
  }

  /** The name of what the running drag carries: the item's text, or how many items. */
  get previewLabel(): string {
    return this.drags.session === null
      ? ""
      : keysLabelOf(this.drags.session.source, this.drags.session.keys);
  }

  /** The draggable item's handlers: a pointer drag from the item, and Alt+Enter for a keyboard drag. */
  itemProps(key: Key): Record<string, unknown> {
    if (!this.canDrag(key)) return {};
    return {
      onPointerDown: (event: PointerEvent): void => {
        this.#pending =
          event.button === "primary" && this.drags.session === null
            ? { key, column: event.column, row: event.row }
            : null;
      },
      onPointerMove: (event: PointerEvent): void => {
        this.#pointerMove(event);
      },
      onPointerUp: (event: PointerEvent): void => {
        this.#pointerUp(event);
      },
      onPointerCancel: (): void => {
        this.#pending = null;
        if (this.drags.session?.source === this && this.drags.session.mode === "pointer")
          cancel(this.drags);
      },
      // A wheel step moves the items under a resting pointer.
      onLayoutChange: (): void => repickSoon(this.drags),
      // Enter starts the drag unless it runs the item's action, which Alt+Enter then keeps for the drag.
      onKeyDownCapture: (event: KeyboardEvent): void => {
        if (event.key.toLowerCase() !== "enter") return;
        const alt = event.modifiers.includes("alt");
        if (event.target !== event.currentTarget) return;
        if (event.modifiers.length > (alt ? 1 : 0) || (!alt && this.adapter.hasAction(key))) return;
        event.preventDefault();
        event.stopPropagation();
        this.begin(key, "keyboard");
      },
    };
  }

  /** The props of a `Button slot="drag"` in the item `key`: a keyboard press starts a keyboard drag. */
  dragButtonProps(key: Key): Record<string, unknown> {
    return {
      isDisabled: !this.canDrag(key),
      "aria-label": dndString(this.adapter.locale, "drag")
        .replace("{item}", this.adapter.textOf(key))
        .trim(),
      onPress: (event: { pointerType: string }): void => {
        if (event.pointerType === "keyboard") this.begin(key, "keyboard");
      },
    };
  }

  /** The drop indicator to render before (or after, for the last item) `key`. */
  indicator(key: Key, position: "before" | "after"): ReactNode {
    const target = this.target;
    if (target?.type !== "item" || target.key !== key || target.dropPosition !== position) {
      return null;
    }
    const custom = this.options.renderDropIndicator?.(target);
    return createElement(
      CollectionDndContext.Provider,
      { key: `drop-${position}-${String(key)}`, value: this },
      custom ?? createElement(DropIndicator, { target }),
    );
  }

  /** The default text of the root drop indicator. */
  dropHereLabel(): string {
    return dndString(this.adapter.locale, "dropHere");
  }

  /** The drop indicator of the collection itself, shown while the drag would drop on it. */
  rootIndicator(): ReactNode {
    const target = this.target;
    if (target?.type !== "root") return null;
    return createElement(
      CollectionDndContext.Provider,
      { key: "drop-root", value: this },
      this.options.renderDropIndicator?.(target) ?? createElement(DropIndicator, { target }),
    );
  }

  /** Words for what `target` means, announced as the keyboard drag moves and used to name the indicator. */
  describe(target: DropTarget): string {
    const { locale } = this.adapter;
    if (target.type === "root") {
      return fill(dndString(locale, "root"), { item: this.adapter.label });
    }
    return fill(dndString(locale, target.dropPosition), { item: this.adapter.textOf(target.key) });
  }

  /** Whether the running drag may be dropped here. Nothing behind an open modal takes it. */
  accepts(s: Session): boolean {
    const options = this.options;
    if (!this.enabled || !isReachable(this.adapter.root())) return false;
    const types = options.acceptedDragTypes;
    if (types !== undefined && !s.items.every((item) => types.some((type) => type in item))) {
      return false;
    }
    const internal = s.source === this;
    return (
      (internal && options.onReorder !== undefined) ||
      options.onInsert !== undefined ||
      options.onItemDrop !== undefined ||
      options.onRootDrop !== undefined
    );
  }

  /** The drop targets in keyboard order: before each item (and on it), after the last item, then the collection. */
  targets(s: Session): DropTarget[] {
    if (!this.accepts(s)) return [];
    const options = this.options;
    const internal = s.source === this;
    const insert = (internal && options.onReorder !== undefined) || options.onInsert !== undefined;
    const keys = this.adapter.keys();
    const out: DropTarget[] = [];
    // A dragged item is no target (dropping next to itself changes nothing), nor is anything inside it.
    const skipped = (key: Key): boolean => {
      if (!internal) return false;
      for (let node: Key | null = key; node !== null; node = this.adapter.parentOf(node)) {
        if (s.keys.has(node)) return true;
      }
      return false;
    };
    for (const key of keys) {
      if (skipped(key)) continue;
      if (insert) out.push({ type: "item", key, dropPosition: "before" });
      if (options.onItemDrop !== undefined && !this.adapter.isDisabled(key)) {
        out.push({ type: "item", key, dropPosition: "on" });
      }
    }
    const last = keys.at(-1);
    if (insert && last !== undefined && !skipped(last)) {
      out.push({ type: "item", key: last, dropPosition: "after" });
    }
    if (options.onRootDrop !== undefined) out.push({ type: "root" });
    return out;
  }

  /**
   * Where the items are and start, and how far the shown drop line pushes those after it on, by its
   * own size and a gap: measured as if it were not there, the target does not flicker.
   */
  #measure(keys: readonly Key[], pointer: PointerPoint) {
    const vertical = this.adapter.orientation === "vertical";
    const items = keys.map(
      (key) => pointerPlace(this.adapter.handleOf(key), pointer)?.rect ?? null,
    );
    const shown = pointerPlace(this.indicatorRef.current, pointer)?.rect ?? null;
    const shownAt = shown === null ? Infinity : vertical ? shown.row : shown.column;
    const starts = items.map((item) => (item === null ? null : vertical ? item.row : item.column));
    const pushed = starts.reduce<number>(
      (least, begin) => (begin !== null && begin > shownAt ? Math.min(least, begin) : least),
      Infinity,
    );
    return { items, starts, shownAt, shift: Number.isFinite(pushed) ? pushed - shownAt : 0 };
  }

  /** The place that shows what the pointer would be on without the drop line; null where that is its own. */
  pushedCell(pointer: PointerPoint): PointerPoint | null {
    const place = pointerPlace(this.adapter.root(), pointer);
    if (place === null) return null;
    const { shownAt, shift } = this.#measure(this.adapter.keys(), pointer);
    const vertical = this.adapter.orientation === "vertical";
    const point = vertical ? place.row : place.column;
    if (shift === 0 || point < shownAt) return null;
    const { column, row, columnFraction, rowFraction } = pointer;
    const moved = (vertical ? row + (rowFraction ?? 0) : column + (columnFraction ?? 0)) + shift;
    const cell = Math.floor(moved);
    if (columnFraction === undefined || rowFraction === undefined) {
      return vertical ? { column, row: cell } : { column: cell, row };
    }
    return vertical
      ? { column, row: cell, columnFraction, rowFraction: moved - cell }
      : { column: cell, row, columnFraction: moved - cell, rowFraction };
  }

  /** The box of the item at a cell, whatever lies over it. */
  itemAt(cell: PointerPoint): DirectRect | null {
    for (const key of this.adapter.keys()) {
      const place = pointerPlace(this.adapter.handleOf(key), cell);
      if (place !== null && pointerInside(place)) return place.rect;
    }
    return null;
  }

  /** The target that is at the pointer along this collection, or null. */
  targetAt(s: Session, pointer: PointerPoint): DropTarget | null {
    const list = this.targets(s);
    const place = pointerPlace(this.adapter.root(), pointer);
    if (list.length === 0 || place === null) return null;
    const vertical = this.adapter.orientation === "vertical";
    const point = vertical ? place.row : place.column;
    const find = (key: Key, dropPosition: ItemDropTarget["dropPosition"]): DropTarget | null =>
      list.find((t) => t.type === "item" && t.key === key && t.dropPosition === dropPosition) ??
      null;
    const keys = this.adapter.keys();
    const { items, starts, shownAt, shift } = this.#measure(keys, pointer);
    const after = (index: number): DropTarget | null => {
      const next = keys[index + 1];
      const key = at(keys, index);
      return (
        (next === undefined ? find(key, "after") : find(next, "before")) ??
        (index === keys.length - 1 ? find(key, "after") : null)
      );
    };
    for (const [index, key] of keys.entries()) {
      const item = items[index] ?? null;
      const begin = starts[index] ?? null;
      if (item === null || begin === null) continue;
      const extent = vertical ? item.height : item.width;
      const start = begin > shownAt ? begin - shift : begin;
      if (point >= start + extent) continue;
      // In the gap before this item.
      if (point < start) return find(key, "before") ?? list.find((t) => t.type === "root") ?? null;
      const column = place.column - item.column;
      const hit = {
        key,
        inner: point - start,
        extent,
        column: this.adapter.direction === "rtl" ? item.width - 1 - column : column,
        vertical,
      };
      return dropWithin(hit, find, () => after(index));
    }
    // Past the last item (or an empty collection).
    const root = list.find((t) => t.type === "root") ?? null;
    if (keys.length === 0) return root;
    return after(keys.length - 1) ?? root;
  }

  /** Starts a drag of `key` (and the rest of the selection when `key` is selected). */
  begin(key: Key, mode: DragMode, point?: PointerPoint): boolean {
    const options = this.options;
    if (this.drags.session !== null || !this.canDrag(key) || options.getItems === undefined)
      return false;
    const { manager } = this.adapter;
    const selected = this.adapter
      .keys()
      .filter((candidate) => manager.isSelected(candidate) && !this.adapter.isDisabled(candidate));
    const keys: ReadonlySet<Key> = new Set(manager.isSelected(key) ? selected : [key]);
    const handle = this.adapter.handleOf(key) ?? this.adapter.root();
    const instance = handle === null ? undefined : instanceOfHandle(handle);
    const host = (instance === undefined ? undefined : focusHostOf(instance)) ?? this.drags.host;
    const stopKeys = host?.subscribeKey((event) => onKey(this.drags, event));
    const stopScroll = host?.subscribeScroll(() => {
      started.left = null;
    });
    const started: Session = {
      source: this,
      keys,
      items: options.getItems(keys),
      mode,
      over: null,
      point: point ?? { column: 0, row: 0 },
      left: null,
      host,
      unsubscribe: () => {
        stopKeys?.();
        stopScroll?.();
      },
      edge: null,
    };
    this.drags.session = started;
    this.#pending = null;
    options.onDragStart?.({ keys });
    const text = fill(
      dndString(this.adapter.locale, mode === "keyboard" ? "startKeyboard" : "start"),
      {
        item: keysLabelOf(this, keys),
      },
    );
    announce(this, text);
    if (mode === "keyboard") {
      const first = [this, ...this.drags.droppables]
        .map((dnd) => ({
          dnd,
          target: dnd === this ? dnd.firstTarget(started, key) : dnd.entryTarget(started),
        }))
        .find((entry) => entry.target !== undefined);
      if (first?.target !== undefined) {
        setOver(first.dnd, first.target, false);
        announce(this, `${text} ${first.dnd.describe(first.target)}`);
      }
    }
    this.drags.emit();
    return true;
  }

  /** Where a keyboard drag of `from` starts: the first target after it, so that nothing jumps far. */
  firstTarget(s: Session, from: Key): DropTarget | undefined {
    const list = this.targets(s);
    const keys = this.adapter.keys();
    const origin = keys.indexOf(from);
    const next = list.find((t) => t.type === "item" && keys.indexOf(t.key) > origin);
    return next ?? list.at(-1);
  }

  /** How many items one page holds, judged by the item `key`; at least 1. */
  pageSize(key: Key | undefined): number {
    const box = this.adapter.root()?.getRect();
    if (box === null || box === undefined) return 1;
    const vertical = this.adapter.orientation === "vertical";
    const item = key === undefined ? undefined : this.adapter.handleOf(key)?.getRect();
    const view = vertical ? box.height - this.adapter.coveredRows() : box.width;
    const size = (vertical ? item?.height : item?.width) ?? 1;
    return Math.max(1, Math.floor(view / Math.max(1, size)));
  }

  /** Where a keyboard drag enters this collection from another: the first target now in view. */
  entryTarget(s: Session): DropTarget | undefined {
    const list = this.targets(s);
    const box = this.adapter.root()?.getRect();
    if (box === null || box === undefined) return list[0];
    const top = box.row + this.adapter.coveredRows();
    const shown = list.find((t) => {
      if (t.type !== "item") return false;
      const item = this.adapter.handleOf(t.key)?.getRect();
      return (
        item !== null &&
        item !== undefined &&
        item.row >= top &&
        item.row < box.row + box.height &&
        item.column >= box.column &&
        item.column < box.column + box.width
      );
    });
    return shown ?? list[0];
  }

  /** Scrolls the item beyond the edge the pointer is on into view; false when it is on none. */
  scrollAtEdge(pointer: PointerPoint): boolean {
    const place = pointerPlace(this.adapter.root(), pointer);
    if (place === null || !pointerInside(place) || !isReachable(this.adapter.root())) return false;
    const { rect } = place;
    const vertical = this.adapter.orientation === "vertical";
    const point = vertical ? place.row : place.column;
    const start = vertical ? rect.row : rect.column;
    const end = start + (vertical ? rect.height : rect.width) - 1;
    const delta = point < start + 1 ? -1 : point >= end ? 1 : 0;
    if (delta === 0) return false;
    // Not the neighbour of the item under the pointer: the drop indicator may hold the edge row.
    const beyond = (key: Key): boolean => {
      const item = pointerPlace(this.adapter.handleOf(key), pointer)?.rect ?? null;
      if (item === null) return false;
      const first = vertical ? item.row : item.column;
      return delta > 0 ? first > point : first + (vertical ? item.height : item.width) <= point;
    };
    const keys = this.adapter.keys();
    const next = delta > 0 ? keys.find(beyond) : keys.findLast(beyond);
    if (next === undefined) return false;
    this.adapter.handleOf(next)?.scrollIntoView({ block: "nearest" });
    return true;
  }

  /** Brings the keyboard drag's target into view. */
  revealTarget(): void {
    const s = this.drags.session;
    const target = s?.mode === "keyboard" ? this.target : null;
    if (target?.type !== "item") return;
    const shown = this.indicatorRef.current ?? this.adapter.handleOf(target.key);
    if (shown === undefined) {
      // Not mounted: the commit that mounts it comes back here for its indicator.
      this.adapter.scrollToKey?.(target.key);
      return;
    }
    // The item the drop line is at shows with it, clear of anything that covers the top.
    const before = target.dropPosition === "before" ? 1 : 0;
    const after = target.dropPosition === "after" ? 1 : 0;
    shown.scrollIntoView({
      block: "nearest",
      scrollMargin: {
        top: this.adapter.coveredRows() + after,
        bottom: before,
        left: 1,
        right: 1,
      },
    });
  }

  #pointerMove(event: PointerEvent): void {
    const pending = this.#pending;
    if (this.drags.session === null && pending !== null) {
      if (event.column === pending.column && event.row === pending.row) return;
      this.begin(pending.key, "pointer", pointOf(event));
    }
    const s = this.drags.session;
    if (s === null || s.source !== this || s.mode !== "pointer") return;
    movePointer(s, event);
    pick(s);
    watchEdge(s);
    this.drags.emit();
  }

  #pointerUp(event: PointerEvent): void {
    this.#pending = null;
    const s = this.drags.session;
    if (s === null || s.source !== this || s.mode !== "pointer") return;
    movePointer(s, event);
    pick(s);
    if (s.over === null) cancel(this.drags);
    else drop(s);
  }

  /** Called by the owner while it is mounted: registers the collection as a drop target. */
  register(): () => void {
    this.drags.droppables.add(this);
    return () => {
      this.drags.droppables.delete(this);
      if (this.drags.session?.source === this) cancel(this.drags, false);
      else if (this.drags.session?.over?.dnd === this) {
        this.drags.session.over = null;
        this.drags.emit();
      }
    };
  }
}

function announce(owner: CollectionDnd, text: string): void {
  owner.drags.announcement = { owner, text };
}

function setOver(dnd: CollectionDnd, target: DropTarget | null, speak: boolean): void {
  const s = dnd.drags.session;
  if (s === null) return;
  const same =
    s.over === null
      ? target === null
      : target !== null && s.over.dnd === dnd && sameTarget(s.over.target, target);
  if (same) return;
  s.over = target === null ? null : { dnd, target };
  if (speak && target !== null) announce(dnd, dnd.describe(target));
}

function movePointer(s: Session, event: PointerEvent): void {
  if (event.column !== s.point.column || event.row !== s.point.row) s.left = null;
  s.point = pointOf(event);
}

function pick(s: Session): void {
  const over = pickTarget(s);
  setOver(over?.dnd ?? s.source, over?.target ?? null, false);
}

function finish(s: Session, isDropped: boolean): void {
  s.source.drags.session = null;
  s.unsubscribe();
  stopEdge(s);
  s.source.options.onDragEnd?.({ keys: s.keys, isDropped });
}

function drop(s: Session): void {
  const over = s.over;
  if (over === null) return;
  const { dnd, target } = over;
  const options = dnd.options;
  const internal = s.source === dnd;
  announce(
    s.source,
    fill(dndString(s.source.adapter.locale, "dropped"), { item: keysLabelOf(s.source, s.keys) }),
  );
  finish(s, true);
  if (target.type === "root") options.onRootDrop?.({ items: s.items, isInternal: internal });
  else if (target.dropPosition === "on") {
    options.onItemDrop?.({ items: s.items, target, isInternal: internal });
  } else if (internal && options.onReorder !== undefined) {
    options.onReorder({ keys: s.keys, target });
  } else options.onInsert?.({ items: s.items, target });
  s.source.drags.emit();
}

function keysLabelOf(source: CollectionDnd, keys: ReadonlySet<Key>): string {
  const [first] = keys;
  return keys.size === 1 && first !== undefined
    ? source.adapter.textOf(first)
    : fill(dndString(source.adapter.locale, "items"), { count: String(keys.size) });
}

function cancel(drags: DragState, speak = true): void {
  const s = drags.session;
  if (s === null) return;
  if (speak) announce(s.source, dndString(s.source.adapter.locale, "cancelled"));
  finish(s, false);
  drags.emit();
}

function stopEdge(s: Session): void {
  s.edge?.cancel();
  s.edge = null;
}

/** Keeps scrolling while the pointer is held at an edge of the collection it is over. */
function watchEdge(s: Session): void {
  stopEdge(s);
  const scroll = (): boolean => (s.over?.dnd ?? s.source).scrollAtEdge(s.point);
  if (!scroll()) return;
  s.edge = startInterval(() => {
    if (!scroll()) return stopEdge(s);
    pick(s);
    s.source.drags.emit();
  }, EDGE_SCROLL_MS);
}

/** Picks the pointer drag's target again, once for the items one commit moved. */
function repickSoon(drags: DragState): void {
  if (drags.repicking || drags.session?.mode !== "pointer") return;
  drags.repicking = true;
  queueMicrotask(() => {
    drags.repicking = false;
    if (drags.session?.mode !== "pointer") return;
    pick(drags.session);
    drags.emit();
  });
}

/** Moves the keyboard drag to the next or previous target of the collection it is over. */
function step(s: Session, delta: number): void {
  const dnd = s.over?.dnd ?? s.source;
  const list = dnd.targets(s);
  if (list.length === 0) return;
  const over = s.over;
  const position = over === null ? -1 : list.findIndex((t) => sameTarget(t, over.target));
  const index =
    position === -1
      ? delta > 0
        ? 0
        : list.length - 1
      : Math.min(list.length - 1, Math.max(0, position + delta));
  const target = list[index];
  if (target !== undefined) setOver(dnd, target, true);
}

/** Moves the keyboard drag by the rows one page of the collection shows, to the same kind of drop there. */
function stepPage(s: Session, direction: 1 | -1): void {
  const over = s.over;
  const dnd = over?.dnd ?? s.source;
  const list = dnd.targets(s);
  const keys = dnd.adapter.keys();
  const indexOf = (t: DropTarget): number =>
    t.type === "item" ? keys.indexOf(t.key) : keys.length;
  const from = over === null ? 0 : indexOf(over.target);
  const goal = from + direction * dnd.pageSize(keys[Math.min(from, keys.length - 1)]);
  const reaches = (t: DropTarget): boolean => (indexOf(t) - goal) * direction >= 0;
  const found = direction > 0 ? list.find(reaches) : list.findLast(reaches);
  const end = direction > 0 ? list.at(-1) : list[0];
  if (found === undefined) {
    if (end !== undefined) setOver(dnd, end, true);
    return;
  }
  const position = over?.target.type === "item" ? over.target.dropPosition : undefined;
  const alike = list.find(
    (t) =>
      t.type === "item" &&
      found.type === "item" &&
      t.key === found.key &&
      t.dropPosition === position,
  );
  setOver(dnd, alike ?? found, true);
}

/** Moves the keyboard drag to the first target of the next or previous collection that takes it. */
function stepCollection(s: Session, delta: number): void {
  const all = [...s.source.drags.droppables].filter((dnd) => dnd.targets(s).length > 0);
  if (all.length === 0) return;
  const current = s.over?.dnd ?? s.source;
  const position = all.indexOf(current);
  const next = all[(Math.max(position, 0) + delta + all.length) % all.length];
  const target = next?.entryTarget(s);
  if (next !== undefined && target !== undefined) setOver(next, target, true);
}

function onKey(drags: DragState, event: DirectKeyObservation): void {
  const s = drags.session;
  if (s === null || event.phase === "release") return;
  // A modal opened over the collection: the keys are its own.
  if (s.mode === "keyboard" && !isReachable(s.source.adapter.root())) {
    cancel(drags);
    return;
  }
  const key = event.key.toLowerCase();
  if (key === "escape") {
    event.consume();
    cancel(drags);
    return;
  }
  if (s.mode !== "keyboard") return;
  event.consume();
  const shift = event.modifiers.includes("shift");
  if (key === "enter") {
    if (event.phase === "press" && s.over !== null) drop(s);
    return;
  }
  if (key === "arrowdown" || key === "arrowright") step(s, 1);
  else if (key === "arrowup" || key === "arrowleft") step(s, -1);
  else if (key === "pagedown") stepPage(s, 1);
  else if (key === "pageup") stepPage(s, -1);
  else if (key === "end") step(s, Number.MAX_SAFE_INTEGER);
  else if (key === "home") step(s, -Number.MAX_SAFE_INTEGER);
  else if (key === "tab") stepCollection(s, shift ? -1 : 1);
  else return;
  drags.emit();
}

/**
 * The drag and drop state of a list-like collection: item drag props, the drop indicators, the
 * live announcements and the pointer drag preview. Inert without `hooks`.
 */
export function useCollectionDnd(adapter: DndAdapter): CollectionDnd {
  const host = useContext(FocusHostContext);
  const [dnd] = useState(() => new CollectionDnd(adapter, dragsOf(host)));
  // The latest adapter is what handlers read; the drag state itself lives outside React.
  dnd.adapter = adapter;
  const enabled = dnd.enabled;
  useLayoutEffect(() => (enabled ? dnd.register() : undefined), [dnd, enabled]);
  // After the render that shows the indicator, so that it is scrolled to as well.
  useLayoutEffect(() => dnd.revealTarget());
  // A namespace read: React 17 lacks the hook, and a named import would fail before the version guard.
  React.useSyncExternalStore(enabled ? dnd.drags.subscribe : noopSubscribe, () =>
    enabled ? dnd.signature() : "",
  );
  return dnd;
}

function noopSubscribe(): () => void {
  return () => undefined;
}
