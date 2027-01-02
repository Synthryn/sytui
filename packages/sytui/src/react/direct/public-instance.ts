import type { TerminalFocus } from "../../runtime/terminal-focus.ts";
import type { ReactPrimitiveHandle, ReactPrimitiveType } from "../host-types.ts";
import type { DirectInstance } from "./contract.ts";
import { idKey } from "./props.ts";
import {
  pointerInside,
  type PointerHit,
  type PointerPlace,
  type PointerPoint,
} from "./pointer-place.ts";

/** An element as a cell shows it. */
export interface ShownElement extends PointerHit {
  readonly element: DirectInstance;
}

/** A rectangle in terminal cells: the top-left corner and the size. */
export interface DirectRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

/** The scroll state of an element: its offset, and the size of everything it can scroll through, in cells. */
export interface DirectScrollInfo {
  readonly offset: { readonly row: number; readonly column: number };
  readonly extent: { readonly width: number; readonly height: number };
}

/** What `onLayoutChange` receives: the element's placement and scroll state after an accepted commit changed any of them. */
export interface DirectLayoutEvent {
  readonly type: "layoutchange";
  readonly scrollOffset: DirectScrollInfo["offset"];
  readonly scrollExtent: DirectScrollInfo["extent"];
  /** The border box. */
  readonly rect: DirectRect;
  /** The box inside border and padding: the viewport of a scroll container. */
  readonly contentRect: DirectRect;
  readonly target: DirectHandle;
}

/**
 * What `onScroll` receives: a wheel or key gesture moved the element. The offset is the row the
 * host asked for, which the frame being scheduled will show, so a thumb or position readout set
 * from it lands in that same frame instead of one behind `onLayoutChange`.
 */
export interface DirectScrollEvent {
  readonly type: "scroll";
  readonly scrollOffset: DirectScrollInfo["offset"];
  readonly scrollExtent: DirectScrollInfo["extent"];
  /** The box inside border and padding: the viewport of a scroll container. */
  readonly contentRect: DirectRect;
  readonly target: DirectHandle;
}

/**
 * What `onWheel` receives: a wheel report over the element. The element claims the report, so it
 * scrolls nothing unless the handler forwards it. `deltaRow` is the report's rows (negative is up),
 * `deltaColumn` its columns (negative is left); Shift turns a vertical wheel into columns.
 */
export interface DirectWheelEvent {
  readonly type: "wheel";
  readonly deltaRow: number;
  readonly deltaColumn: number;
  /** When the report arrived, in milliseconds; reports of one wheel notch arrive together. */
  readonly timeStamp: number;
  /** Held modifiers, named as in pointer events. */
  readonly modifiers: readonly string[];
  readonly target: DirectHandle;
  /** Scrolls `scroller` (or the container above it) as the wheel would have scrolled it, with the same acceleration. */
  scroll(scroller: DirectHandle): void;
}

/** A place or a distance in a scroll container, in cells; an axis left out does not move. */
export interface DirectScrollPosition {
  readonly row?: number;
  readonly column?: number;
}

/** How `DirectHandle.scrollTo` gets there. */
export interface DirectScrollToOptions {
  readonly smooth?: boolean;
}

/** Cells kept clear on each side of the revealed element (rows above and below, columns beside it); a number sets all four. */
export type DirectScrollInsets =
  | number
  | {
      readonly top?: number;
      readonly right?: number;
      readonly bottom?: number;
      readonly left?: number;
    };

/** How `DirectHandle.scrollIntoView` aligns the element, as `Element.scrollIntoView` does. */
export interface DirectScrollIntoViewOptions extends DirectScrollToOptions {
  /** Where the element lands in the scroll container; default `"start"`, as on the web. */
  readonly block?: "start" | "center" | "end" | "nearest";
  /** The same sideways, in a container that scrolls columns; default `"nearest"`, as on the web. */
  readonly inline?: "start" | "center" | "end" | "nearest";
  /** Like `scroll-margin`: cells around the element that must show with it; a side given here replaces its `scroll-m*` class. */
  readonly scrollMargin?: DirectScrollInsets;
  /** Like the container's `scroll-padding`: cells at its edges nothing is aligned into; a side given here replaces its `scroll-p*` class. */
  readonly scrollPadding?: DirectScrollInsets;
}

export interface DirectFocusOptions {
  readonly preventScroll?: boolean;
}

/** What `ref.current` holds for a direct host element. */
export interface DirectHandle extends ReactPrimitiveHandle {
  /**
   * Asks the host to move native focus to this element. As in HTML, the containers it is in scroll
   * it into view unless `preventScroll` is set. `autoFocus` in an item a feed mounts out of view and
   * the focus given back by a closing dialog, popover or menu scroll nothing.
   */
  focus(options?: DirectFocusOptions): void;
  /** Releases native focus when this element holds it. */
  blur(): void;
  /**
   * The border box of this element in cells, as of the last accepted commit; null before the first
   * commit that placed it (or while it has no placement, e.g. `hidden`).
   */
  getRect(): DirectRect | null;
  /** The scroll offset and extent as of the last accepted commit; null while the element has no placement. */
  getScroll(): DirectScrollInfo | null;
  /**
   * Moves a `view`/`scroll-area` to an absolute row, or `{ row, column }`, (the layout clamps it;
   * `Infinity` is the end, of whatever the frame that shows it lays out) and
   * asks for the frame that shows it. `getScroll()` reports it after that frame is accepted. `smooth` glides there over about a
   * tenth of a second, row by row, when the move is more than a row or two and the user did not ask
   * for reduced motion; any other scroll of the element ends the glide where it stands.
   */
  scrollTo(to: number | DirectScrollPosition, options?: DirectScrollToOptions): void;
  /** `scrollTo` by a distance from where the last accepted commit left the element. */
  scrollBy(by: DirectScrollPosition, options?: DirectScrollToOptions): void;
  /**
   * Scrolls the scrollable ancestors (`overflow-y-auto`, `scroll-area`) so this element shows,
   * as `Element.scrollIntoView` does, from the geometry of the last accepted commit. An element the
   * last commit did not place yet is revealed after the commit that places it. Every scrolling
   * ancestor moves as far as it needs to.
   */
  scrollIntoView(options?: DirectScrollIntoViewOptions): void;
  /** Selects all text of an `input`, as `HTMLInputElement.select` does. Does not move focus. */
  select(): void;
  /**
   * Selects the text of an `input` from `start` to `end` with the caret at `end`, as
   * `HTMLInputElement.setSelectionRange` does. Offsets are UTF-16 units; they are clamped to the text
   * and widened to whole characters. Does not move focus. Nothing happens on any other element, on a
   * disabled field or during IME composition.
   */
  setSelectionRange(start: number, end: number): void;
}

/** One pointer report as global observers see it, before any element receives it. */
export interface DirectPointerObservation extends PointerPoint {
  readonly phase: "press" | "move" | "release" | "cancel" | "wheel";
  readonly button: string;
  /** The element under the pointer, null over nothing the tree owns. */
  readonly target: DirectHandle | null;
  /**
   * Keeps the press (and its release) from reaching elements: no `onPointerDown`, `onPressStart` or
   * `onPress`, and no pointer capture. Only a press can be consumed; hover and focus are unaffected.
   */
  consume(): void;
}

/** One key stroke as the global key observers see it, before it reaches any element. */
export interface DirectKeyObservation {
  readonly phase: "press" | "repeat" | "release";
  readonly key: string;
  readonly modifiers: readonly string[];
  /** The element holding focus, null when nothing does. */
  readonly target: DirectHandle | null;
  /** Keeps the stroke from reaching elements and the host's own key handling. */
  consume(): void;
}

/**
 * What a scroll comes from: a gesture or an offset the app asks for, a `focus()` whose element may
 * have to be scrolled to, or the engine, which has just scrolled to the focused element.
 */
export type ScrollRequestSource = "scroll" | "focus" | "reveal";

/** Hears which containers a scroll may move, and what it comes from. */
export type ScrollRequestListener = (
  moves: (container: bigint) => boolean,
  source: ScrollRequestSource,
) => void;

/** The application an instance belongs to, as the focus tree-walkers see it. */
export interface DirectFocusHost {
  /** The elements at the top of the tree. */
  roots(): readonly DirectInstance[];
  /** The element that holds native focus, if the host has one for it. */
  focused(): DirectInstance | undefined;
  /** The focus of the terminal window the app runs in. */
  readonly terminalFocus: TerminalFocus;
  /** The element a window cell shows that takes the pointer, and what it is painted over. */
  elementAt(column: number, row: number): ShownElement | null;
  /** Observes every pointer report, in subscription order, ahead of the elements; returns the unsubscribe. */
  subscribePointer(listener: (event: DirectPointerObservation) => void): () => void;
  /**
   * Tells `listener` where `instance` is first placed, before the frame that places it is drawn:
   * what it changes in the tree is drawn instead. Returns the unsubscribe.
   */
  awaitPlace(instance: DirectInstance, listener: (rect: DirectRect) => void): () => void;
  /** Observes every commit that reached the terminal; returns the unsubscribe. */
  subscribeCommit(listener: () => void): () => void;
  /**
   * Observes every scroll anyone asks for (a wheel, a key, the app, `focus()`), as it is asked and
   * before a frame shows it, and with `"reveal"` those the engine made to show the focused element,
   * with the commit that made them. `moves` says whether the container with that native node may
   * move. Returns the unsubscribe.
   */
  subscribeScrollRequest(listener: ScrollRequestListener): () => void;
  /** Observes every container that scrolled, after the commit that moved it; returns the unsubscribe. */
  subscribeScroll(listener: (scrolled: DirectInstance) => void): () => void;
  /** Observes every key stroke, in subscription order, ahead of the elements; returns the unsubscribe. */
  subscribeKey(listener: (event: DirectKeyObservation) => void): () => void;
}

/** The focus and geometry paths of one instance; the interaction graph binds them when the instance mounts. */
export interface DirectFocusTarget {
  /** `atMount`: the element takes it with `autoFocus` as it mounts, which takes no reader of a feed along. */
  focus(options?: DirectFocusOptions, atMount?: boolean): void;
  handOnMountFocus(): void;
  blur(): void;
  focusStaysPut(): boolean;
  focusedAtMount(): boolean;
  rect(): DirectRect | null;
  place(point: PointerPoint): PointerPlace | null;
  reachable(): boolean;
  scroll(): DirectScrollInfo | null;
  scrollTo(to: DirectScrollPosition, smooth: boolean): void;
  scrollIntoView(options: DirectScrollIntoViewOptions): void;
  setSelection(start: number, end: number): void;
  readonly host: DirectFocusHost;
}

const PUBLIC_TYPES: Readonly<Record<string, true>> = {
  "custom-surface": true,
  input: true,
  overlay: true,
  "scroll-area": true,
  text: true,
  view: true,
};
const focusTargets = new WeakMap<DirectInstance, DirectFocusTarget>();
const handles = new WeakMap<DirectInstance, DirectHandle>();
const instances = new WeakMap<DirectHandle, DirectInstance>();
/** What a focus walker called without a root acts on. Only right where one app runs: components name theirs. */
let latestHost: WeakRef<DirectFocusHost> | undefined;

/** Routes `focus()`/`blur()` of the instance's public handle. Weakly held; dies with the instance. */
export function bindInstanceFocus(instance: DirectInstance, target: DirectFocusTarget): void {
  focusTargets.set(instance, target);
  latestHost = new WeakRef(target.host);
}

/** Detaches a handle from its host: a handle kept past unmount no longer reports a rect or takes focus. */
export function unbindInstanceFocus(instance: DirectInstance): void {
  focusTargets.delete(instance);
}

/** The host of the most recently mounted element: the application focus walkers act on without a root. */
export function latestFocusHost(): DirectFocusHost | undefined {
  return latestHost?.deref();
}

/** The host a handle's element is mounted in. */
export function focusHostOf(instance: DirectInstance): DirectFocusHost | undefined {
  return focusTargets.get(instance)?.host;
}

/** The instance behind a public handle, or undefined for a handle this module did not make. */
export function instanceOfHandle(handle: DirectHandle): DirectInstance | undefined {
  return instances.get(handle);
}

/** The box of a handle's element and a pointer in one measure; null while the element has no placement. */
export function pointerPlace(
  handle: DirectHandle | null | undefined,
  point: PointerPoint,
): PointerPlace | null {
  const instance = handle === null || handle === undefined ? undefined : instances.get(handle);
  return instance === undefined ? null : (focusTargets.get(instance)?.place(point) ?? null);
}

/** Whether the element of a handle is mounted, not hidden and not behind an open modal. */
export function isReachable(handle: DirectHandle | null): boolean {
  const instance = handle === null ? undefined : instances.get(handle);
  return instance !== undefined && focusTargets.get(instance)?.reachable() === true;
}

/**
 * Focuses an element with `autoFocus` as it mounts: unlike `focus()`, that scrolls nothing. A handle
 * from another copy of the library knows `focus()` alone.
 */
export function focusAtMount(handle: DirectHandle | null): void {
  const instance = handle === null ? undefined : instances.get(handle);
  if (instance === undefined) handle?.focus();
  else focusTargets.get(instance)?.focus(undefined, true);
}

/**
 * `root` mounts with `autoFocus` and gives it to an element inside: the next `focus()` there is that
 * focus, as if the element itself had `autoFocus`.
 */
export function handOnMountFocus(root: DirectHandle | null): void {
  const instance = root === null ? undefined : instances.get(root);
  if (instance !== undefined) focusTargets.get(instance)?.handOnMountFocus();
}

/** Whether the focus the element of a handle has came by a press or with `preventScroll`: nothing scrolls to it. */
export function focusStaysPut(handle: DirectHandle | null): boolean {
  const instance = handle === null ? undefined : instances.get(handle);
  return instance !== undefined && focusTargets.get(instance)?.focusStaysPut() === true;
}

/**
 * Whether the element of a handle has the focus it took with `autoFocus` as it mounted in a feed.
 * Messages mount ahead of view, where nobody went: a control that shows itself on focus leaves them.
 */
export function focusedAheadOfView(handle: DirectHandle | null): boolean {
  const instance = handle === null ? undefined : instances.get(handle);
  if (instance === undefined || focusTargets.get(instance)?.focusedAtMount() !== true) return false;
  let at = instance.parent;
  // What a message opens over the screen is in view.
  while (at !== null && at.kind !== "overlay" && at.props.role !== "feed") at = at.parent;
  return at !== null && at.kind !== "overlay";
}

/** Whether the pointer is on the element of a handle, to the pixel where both are known to it. */
export function isPointerOver(
  handle: DirectHandle | null | undefined,
  point: PointerPoint,
): boolean {
  const place = pointerPlace(handle, point);
  return place !== null && pointerInside(place);
}

/** The frozen public handle of an instance, the same object for its whole life. */
export function publicInstanceOf(instance: DirectInstance): DirectHandle {
  const existing = handles.get(instance);
  if (existing !== undefined) return existing;
  const kind =
    instance.type === "#text"
      ? "text"
      : Object.hasOwn(PUBLIC_TYPES, instance.type)
        ? instance.type
        : "view";
  const handle: DirectHandle = Object.freeze({
    kind: kind as ReactPrimitiveType | "text",
    // Read once, when the handle is made.
    id: idKey(instance.props.id),
    focus: (options?: DirectFocusOptions): void => focusTargets.get(instance)?.focus(options),
    blur: (): void => focusTargets.get(instance)?.blur(),
    getRect: (): DirectRect | null => focusTargets.get(instance)?.rect() ?? null,
    getScroll: (): DirectScrollInfo | null => focusTargets.get(instance)?.scroll() ?? null,
    scrollTo: (to: number | DirectScrollPosition, options?: DirectScrollToOptions): void =>
      focusTargets
        .get(instance)
        ?.scrollTo(typeof to === "number" ? { row: to } : to, options?.smooth === true),
    scrollBy: (by: DirectScrollPosition, options?: DirectScrollToOptions): void => {
      const target = focusTargets.get(instance);
      const from = target?.scroll()?.offset;
      if (target === undefined || from === undefined) return;
      const to = {
        ...(by.row === undefined ? {} : { row: Math.max(0, from.row + by.row) }),
        ...(by.column === undefined ? {} : { column: Math.max(0, from.column + by.column) }),
      };
      target.scrollTo(to, options?.smooth === true);
    },
    scrollIntoView: (options?: DirectScrollIntoViewOptions): void =>
      focusTargets.get(instance)?.scrollIntoView(options ?? {}),
    select: (): void => focusTargets.get(instance)?.setSelection(0, Number.POSITIVE_INFINITY),
    setSelectionRange: (start: number, end: number): void =>
      focusTargets.get(instance)?.setSelection(start, end),
  });
  handles.set(instance, handle);
  instances.set(handle, instance);
  return handle;
}
