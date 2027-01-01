import type { NativeGeometryPlacement, NativeGeometryRect } from "../host/index.ts";
import type { Page, PageElement } from "./elements-tree.ts";
import type { PageStyles } from "./styles.ts";

const AXES = ["columns", "rows"] as const;
type Axis = (typeof AXES)[number];

/** Cells along one axis, `end` not included. */
interface Extent {
  readonly start: number;
  readonly end: number;
}
type Extents = Readonly<Record<Axis, Extent>>;

const extents = ({ column, row, width, height }: NativeGeometryRect): Extents => ({
  columns: { start: column, end: column + width },
  rows: { start: row, end: row + height },
});

const meet = (a: Extent, b: Extent): Extent => ({
  start: Math.max(a.start, b.start),
  end: Math.min(a.end, b.end),
});

const isEmpty = ({ start, end }: Extent): boolean => start >= end;

/** The part of an element that is on screen; null when nothing is. */
export function shownRect({ visible, clippedRect }: NativeGeometryPlacement) {
  if (!visible || clippedRect === null) return null;
  return clippedRect.width > 0 && clippedRect.height > 0 ? clippedRect : null;
}

/** Whether all of `rect` is in `shown`. Text may show past its box. */
export function isWhole(rect: NativeGeometryRect, shown: NativeGeometryRect): boolean {
  const box = extents(rect);
  const seen = extents(shown);
  return AXES.every(
    (axis) => seen[axis].start <= box[axis].start && seen[axis].end >= box[axis].end,
  );
}

/** What an element does with what does not fit it, along both axes; null where it is not told. */
function overflowOf(styles: PageStyles, { instance }: PageElement, axis: Axis): string | null {
  const resolved = styles.of(instance);
  if (resolved === null) return null;
  const word = (key: string): string | null => {
    const found = resolved.get(key);
    return found === undefined ? "visible" : found.from === null ? null : found.value;
  };
  const [own, other] =
    axis === "columns"
      ? [word("overflow-x"), word("overflow-y")]
      : [word("overflow-y"), word("overflow-x")];
  // As in CSS: beside an axis that hides or scrolls, the other one scrolls too.
  if (own === "visible" && other !== "visible" && other !== "clip") {
    return other === null ? null : "auto";
  }
  return own;
}

/** Whether an element cuts what is inside it along `axis`; null when the page does not tell. */
function clips(styles: PageStyles, element: PageElement, axis: Axis): boolean | null {
  const { instance, placement } = element;
  if (instance.kind === "input" || instance.kind === "scroll-area") return true;
  if (placement.scrollLocked?.[axis] === true || placement.scrollOffset[axis] > 0) return true;
  const overflow = overflowOf(styles, element, axis);
  return overflow === null ? null : overflow !== "visible";
}

/** The value of `position` an element has by its own classes; null where it is not told. */
function positionOf(styles: PageStyles, { instance }: PageElement): string | null {
  const resolved = styles.of(instance);
  if (resolved === null) return null;
  const found = resolved.get("position");
  if (found === undefined) return "static";
  return found.from === null ? null : found.value;
}

interface Container {
  readonly around: PageElement;
  /** False where the page does not tell whether the element is placed by this one. */
  readonly sure: boolean;
}

/**
 * The elements that can cut one, the nearest first. An overlay leaves the boxes around it, and an
 * absolute box those that do not place it.
 */
function* containers(styles: PageStyles, element: PageElement): Generator<Container> {
  let inner = element;
  while (inner.parent !== null && !inner.placement.isOverlay) {
    const position = positionOf(styles, inner);
    if (position === "fixed") return;
    let around: PageElement | null = inner.parent;
    if (position === "absolute") {
      while (around !== null && positionOf(styles, around) === "static") around = around.parent;
      if (around === null) return;
    }
    const doubtful =
      position === null || (position === "absolute" && positionOf(styles, around) === null);
    yield { around, sure: !doubtful };
    inner = around;
  }
}

/** What cuts an element of which a part is shown. */
function cutterOfPart(
  page: Page,
  styles: PageStyles,
  element: PageElement,
  shown: Extents,
): string | null {
  const box = extents(element.placement.rect);
  let unknown = false;
  for (const { around, sure } of containers(styles, element)) {
    const outer = extents(around.placement.rect);
    const inner = extents(around.placement.contentRect);
    for (const axis of AXES) {
      const seen = shown[axis];
      // The edge of a cut lies between the content and the border of the element that cuts.
      const cut =
        (seen.start > box[axis].start &&
          seen.start >= outer[axis].start &&
          seen.start <= inner[axis].start) ||
        (seen.end < box[axis].end && seen.end <= outer[axis].end && seen.end >= inner[axis].end);
      if (!cut) continue;
      const answer = sure ? clips(styles, around, axis) : null;
      if (answer === true) return around.id;
      unknown ||= answer === null;
    }
  }
  return unknown ? null : atScreenEdge(page, shown, box);
}

/** `screen` when a part of the box lies past the edge the shown part ends at. */
function atScreenEdge({ commit }: Page, shown: Extents, box: Extents): string | null {
  const size = { columns: commit.columns, rows: commit.rows };
  return AXES.some(
    (axis) =>
      (shown[axis].start === 0 && box[axis].start < 0) ||
      (shown[axis].end === size[axis] && box[axis].end > size[axis]),
  )
    ? "screen"
    : null;
}

/** What leaves nothing of an element on screen. */
function cutterOfAll({ commit }: Page, styles: PageStyles, element: PageElement): string | null {
  const left = { ...extents(element.placement.rect) };
  if (AXES.some((axis) => isEmpty(left[axis]))) return null;
  let unknown = false;
  for (const { around, sure } of containers(styles, element)) {
    const shown = shownRect(around.placement);
    const outer = extents(around.placement.rect);
    const inner = extents(around.placement.contentRect);
    const seen = shown === null ? null : extents(shown);
    for (const axis of AXES) {
      if (!isEmpty(meet(left[axis], inner[axis]))) continue;
      // Under the border the box itself is not proof: the border has to be on screen there.
      const gone =
        isEmpty(meet(left[axis], outer[axis])) ||
        (seen !== null && !isEmpty(meet(left[axis], seen[axis])));
      if (!gone) continue;
      const answer = sure ? clips(styles, around, axis) : null;
      if (answer === true) return unknown ? null : around.id;
      unknown ||= answer === null;
    }
    for (const axis of AXES) {
      if (sure && clips(styles, around, axis) === true) left[axis] = meet(left[axis], outer[axis]);
    }
  }
  const screen: Extents = {
    columns: { start: 0, end: commit.columns },
    rows: { start: 0, end: commit.rows },
  };
  return !unknown && AXES.some((axis) => isEmpty(meet(left[axis], screen[axis]))) ? "screen" : null;
}

/** The id of the nearest element that cuts this one, or `screen`; null when whole or not known. */
export function clippedBy(page: Page, styles: PageStyles, element: PageElement): string | null {
  const shown = shownRect(element.placement);
  if (shown === null) return cutterOfAll(page, styles, element);
  if (isWhole(element.placement.rect, shown)) return null;
  return cutterOfPart(page, styles, element, extents(shown));
}

const SCROLLS = new Set(["auto", "scroll"]);

/** Offset and content size of an element that scrolls, by the wheel or only by its code. */
export function scrollOf(styles: PageStyles, element: PageElement) {
  const { instance, placement } = element;
  // A field's content size tells how long its value is, also of a hidden one.
  if (instance.kind === "input") return null;
  const { scrollOffset, scrollLocked, scrollExtent } = placement;
  const scrolls = AXES.some(
    (axis) =>
      instance.kind === "scroll-area" ||
      scrollOffset[axis] > 0 ||
      scrollLocked?.[axis] === true ||
      SCROLLS.has(overflowOf(styles, element, axis) ?? ""),
  );
  if (!scrolls) return null;
  return {
    x: scrollOffset.columns,
    y: scrollOffset.rows,
    width: scrollExtent.width,
    height: scrollExtent.height,
  };
}
