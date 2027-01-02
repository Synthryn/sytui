import { createElement, type ReactElement } from "react";
import type { DirectHandle } from "../../src/react/index.ts";

export type Place = "static" | "relative" | "absolute" | "fixed" | "sticky";
export type Scroll = "none" | "rows" | "columns" | "both" | "hidden" | "clip";
export type Flow = "column" | "row" | "column-reverse" | "row-reverse" | "block";

/** Distances in CSS pixels; a cell is 8 by 16 of them. */
export interface Inset {
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
}

/** One element of a random page. */
export interface Box {
  readonly id: number;
  /** A field holds the cursor when it has the focus; a thumb shows how far its anchor is scrolled. */
  readonly kind: "box" | "text" | "line" | "menu" | "field" | "thumb";
  readonly place: Place;
  readonly inset: Inset;
  readonly scroll: Scroll;
  readonly flow: Flow;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly padding: number;
  /** Border and round corners, which cut what is pressed and what shows. */
  readonly frame: "none" | "border" | "round";
  readonly shift: readonly [number, number];
  readonly follows: boolean;
  /** In the middle of its free space, which can leave what it holds on half a row. */
  readonly centres: boolean;
  readonly isHidden: boolean;
  readonly color: number;
  readonly text: string;
  readonly anchor: number | undefined;
  readonly side: string;
  readonly children: readonly Box[];
}

export const PLAIN: Omit<Box, "id"> = {
  kind: "box",
  place: "static",
  inset: {},
  scroll: "none",
  flow: "column",
  width: undefined,
  height: undefined,
  padding: 0,
  frame: "none",
  shift: [0, 0],
  follows: false,
  centres: false,
  isHidden: false,
  color: 0,
  text: "",
  anchor: undefined,
  side: "bottom",
  children: [],
};

export const scrollsRows = ({ scroll }: Box): boolean => scroll === "rows" || scroll === "both";
export const scrollsColumns = ({ scroll }: Box): boolean =>
  scroll === "columns" || scroll === "both";

/** `box` and everything in it, in document order. */
export function everyBox(box: Box): readonly Box[] {
  return [box, ...box.children.flatMap(everyBox)];
}

/** `root` with the box `id` changed; the boxes that are left alone stay the same objects. */
export function changeBox(root: Box, id: number, change: (box: Box) => Box | null): Box {
  const visit = (box: Box): Box | null => {
    if (box.id === id) return change(box);
    const children = box.children.map(visit);
    return children.every((child, index) => child === box.children[index])
      ? box
      : { ...box, children: children.filter((child) => child !== null) };
  };
  return visit(root) ?? root;
}

const SCROLLS: Readonly<Record<Scroll, string>> = {
  none: "",
  rows: "overflow-y-auto",
  columns: "overflow-x-auto",
  both: "overflow-auto",
  hidden: "overflow-hidden",
  clip: "overflow-clip",
};
const FLOWS: Readonly<Record<Flow, string>> = {
  column: "flex flex-col",
  row: "flex flex-row",
  "column-reverse": "flex flex-col-reverse",
  "row-reverse": "flex flex-row-reverse",
  block: "block",
};
const COLORS = ["", "bg-red-800", "bg-green-800", "bg-blue-800", "bg-amber-800"];
const FRAMES = { none: "", border: "border", round: "rounded-xl border" } as const;

/** What a page gives its elements beside what they are. */
export interface Mounting {
  readonly hold: (id: number, handle: DirectHandle | null) => void;
  /** Where a page that is mounted anew is scrolled to, in cells. */
  readonly startAt?: (id: number) => { readonly row: number; readonly column: number } | undefined;
}

function contentOf(box: Box, mounting: Mounting): readonly (ReactElement | string)[] {
  if (box.kind === "text") return [box.text];
  if (box.kind === "field") return [];
  if (box.kind === "line") {
    const [before = "", strong = "", ...after] = box.text.split(" ");
    return [`${before} `, createElement("b", { key: "b" }, strong), ` ${after.join(" ")}`];
  }
  return box.children.map((child) => elementOf(child, mounting));
}

/** The tag of a box: only a scroll area can follow its end. */
function tagOf(box: Box): string {
  if (box.kind === "menu") return "overlay";
  if (box.kind === "field") return "input";
  if (scrollsRows(box) || scrollsColumns(box)) return "scroll-area";
  return box.kind === "line" ? "p" : "div";
}

function classesOf(box: Box): string {
  const names = [
    box.isHidden ? "hidden" : FLOWS[box.flow],
    SCROLLS[box.scroll],
    box.place === "static" ? "" : box.place,
    box.centres ? "items-center justify-center" : "",
    "flex-none",
    FRAMES[box.frame],
    COLORS[box.color] ?? "",
  ];
  return names.filter((name) => name !== "").join(" ");
}

function styleOf({ inset, width, height, padding, shift }: Box): Readonly<Record<string, unknown>> {
  const moves = shift[0] !== 0 || shift[1] !== 0;
  return {
    ...inset,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(padding === 0 ? {} : { padding }),
    ...(moves ? { translate: `${String(shift[0])}px ${String(shift[1])}px` } : {}),
  };
}

/** What only one kind of element has. */
function ownProps(box: Box): Readonly<Record<string, unknown>> {
  const anchor = `b${String(box.anchor)}`;
  if (box.kind === "menu") return { anchorId: anchor, placement: box.side };
  if (box.kind === "thumb") return { scrollThumbFor: anchor };
  if (box.kind === "field") return { value: box.text, "aria-label": "field" };
  return scrollsRows(box) || scrollsColumns(box)
    ? { scrollId: `b${String(box.id)}`, tabIndex: 0 }
    : {};
}

/** The React element of `box`, with its id as test id. */
export function elementOf(box: Box, mounting: Mounting): ReactElement {
  const at = mounting.startAt?.(box.id);
  const scrolls = scrollsRows(box) || scrollsColumns(box);
  return createElement(
    tagOf(box),
    {
      key: box.id,
      id: `b${String(box.id)}`,
      "data-testid": `b${String(box.id)}`,
      ref: (handle: DirectHandle | null) => mounting.hold(box.id, handle),
      className: classesOf(box),
      style: styleOf(box),
      ...ownProps(box),
      ...(box.follows && scrolls && at === undefined ? { followEnd: true } : {}),
      ...(at === undefined ? {} : { offsetRow: at.row, offsetColumn: at.column }),
    },
    ...contentOf(box, mounting),
  );
}

/**
 * Whether a fixed box that no inset places on an axis is in an absolute or sticky one. Where such a
 * box is depended on how the page came to be as it is.
 */
export function holdsLooseFixedBox(box: Box, isHeld = false): boolean {
  const { top, bottom, left, right } = box.inset;
  const isLoose =
    (top === undefined && bottom === undefined) || (left === undefined && right === undefined);
  if (isHeld && box.place === "fixed" && isLoose) return true;
  const holds = isHeld || box.place === "absolute" || box.place === "sticky";
  return box.children.some((child) => holdsLooseFixedBox(child, holds));
}

