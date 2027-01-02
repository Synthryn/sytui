// Small pages on which a scroll box once stood in a wrong place, each cut down from a random page.
// A cell is 8 by 16 pixels; what is scrolled is counted in rows and columns.
import { PLAIN, type Box } from "./box.ts";
import type { Step } from "./page.ts";
import type { Size } from "./session.ts";

interface Offset {
  readonly row: number;
  readonly column: number;
}

export interface Scene {
  readonly name: string;
  readonly size: Size;
  /** As on a terminal that draws pictures. */
  readonly pictures?: boolean;
  readonly root: Box;
  /** Where the boxes are scrolled to at first. */
  readonly start?: Readonly<Record<number, Offset>>;
  /** What happens, frame by frame, and the page as it is from then on. */
  readonly moves: readonly { readonly steps: readonly Step[]; readonly root?: Box }[];
  /** What a box comes to: the part that shows, as `column,row widthxheight`, or its scroll. */
  readonly ends: Readonly<Record<number, { readonly shows: string } | { readonly at: Offset }>>;
}

const at = (row: number, column = 0): Offset => ({ row, column });
const box = (id: number, looks: Partial<Box>, ...children: readonly Box[]): Box => ({
  ...PLAIN,
  ...looks,
  id,
  children,
});
const text = (id: number, words = "x"): Box => box(id, { kind: "text", text: words });
const field = (id: number, looks: Partial<Box> = {}): Box =>
  box(id, { kind: "field", text: "x", ...looks });
/** An empty box of `rows` rows. */
const space = (id: number, rows: number): Box => box(id, { height: rows * 16 });
const focus = (id: number) => ({ steps: [{ do: "focus", id } as const] });

const FOCUS: readonly Scene[] = [
  {
    name: "a field far below the box it overhangs",
    size: { columns: 30, rows: 13 },
    pictures: true,
    root: box(
      1,
      { scroll: "both" },
      space(2, 2),
      box(
        3,
        { place: "relative" },
        space(4, 2),
        box(
          5,
          { place: "absolute", width: 40 },
          box(6, { padding: 8, frame: "round" }, space(7, 38), field(8)),
        ),
      ),
    ),
    moves: [focus(8)],
    ends: { 8: { shows: "2,3 1x1" } },
  },
  {
    name: "a field longer than both boxes around it",
    size: { columns: 34, rows: 7 },
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "rows", height: 112 },
        space(3, 6),
        box(
          4,
          { scroll: "rows", height: 96 },
          space(5, 5),
          box(6, { scroll: "rows", height: 480 }),
        ),
        space(7, 9),
      ),
    ),
    moves: [focus(6)],
    ends: { 2: { at: at(5) }, 6: { shows: "0,1 34x6" } },
  },
  {
    name: "a field beside the view of the inner box",
    size: { columns: 14, rows: 13 },
    root: box(
      1,
      { scroll: "both" },
      space(2, 12),
      box(
        3,
        { flow: "row", height: 48 },
        box(4, { width: 264 }),
        box(
          5,
          { scroll: "rows", flow: "row", width: 64, height: 112 },
          text(6),
          box(7, { scroll: "rows", width: 432 }, text(8)),
        ),
        box(9, { width: 160 }),
      ),
    ),
    moves: [focus(7)],
    ends: { 7: { shows: "6,8 8x5" } },
  },
  {
    name: "a field in a box that is drawn a row lower",
    size: { columns: 14, rows: 7 },
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "rows", height: 112 },
        space(3, 8),
        box(4, { height: 112, shift: [0, 16] }, field(5)),
      ),
    ),
    start: { 2: at(1) },
    moves: [focus(5)],
    ends: { 5: { shows: "0,1 14x1" } },
  },
  {
    name: "a field that the same frame pushes down",
    size: { columns: 27, rows: 7 },
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "rows", height: 64 },
        text(3, "a text of two lines that takes three"),
        text(4),
        text(5),
        box(6, {}, field(7), text(8)),
      ),
    ),
    moves: [
      {
        steps: [
          { do: "focus", id: 7 },
          { do: "resize", columns: 16, rows: 11 },
        ],
      },
    ],
    ends: { 7: { shows: "0,2 16x1" } },
  },
  {
    name: "a field as high as a box that is half out of view",
    size: { columns: 15, rows: 8 },
    root: box(
      1,
      { scroll: "both" },
      box(2, { scroll: "rows", height: 64 }, space(3, 4), box(4, { scroll: "both", height: 64 })),
      box(5, { height: 80 }, space(6, 7)),
    ),
    start: { 1: at(2) },
    moves: [focus(4)],
    ends: { 4: { shows: "0,0 15x4" } },
  },
  {
    name: "a field that a box between it and its own container does not cut",
    size: { columns: 14, rows: 7 },
    root: box(
      1,
      { scroll: "both" },
      space(2, 8),
      box(
        3,
        { place: "relative", height: 56, width: 180 },
        space(4, 3),
        box(
          5,
          { scroll: "columns", height: 128, frame: "round" },
          box(
            6,
            { place: "absolute" },
            space(7, 2),
            box(8, { scroll: "both", height: 80, width: 176 }),
            space(9, 6),
          ),
        ),
      ),
    ),
    moves: [focus(8)],
    ends: { 8: { shows: "0,2 14x5" } },
  },
  {
    name: "a field in a box that the edge of the screen cuts",
    size: { columns: 13, rows: 10 },
    root: box(
      1,
      { scroll: "both" },
      space(2, 7),
      box(
        3,
        { scroll: "rows", height: 112 },
        space(4, 3),
        box(5, { padding: 8 }, box(6, { scroll: "both", height: 48 })),
        space(7, 1),
      ),
    ),
    moves: [focus(6)],
    ends: { 6: { shows: "1,9 11x1" } },
  },
  {
    name: "a field in a frame that is higher than the view",
    size: { columns: 29, rows: 9 },
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "rows", height: 48 },
        space(3, 2),
        box(4, { frame: "border" }, box(5, { scroll: "both", height: 32 })),
      ),
    ),
    moves: [focus(5)],
    ends: { 5: { shows: "1,1 27x2" }, 2: { at: at(2) } },
  },
  {
    name: "a field that its own box can show without the box around that",
    size: { columns: 17, rows: 12 },
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "rows", height: 64 },
        space(3, 1),
        box(
          4,
          { scroll: "both", height: 48, frame: "border" },
          box(5, { place: "relative", inset: { top: 16, left: 0 } }, field(6), space(7, 4)),
        ),
        space(8, 4),
      ),
    ),
    moves: [focus(6)],
    ends: { 2: { at: at(0) }, 4: { at: at(1) }, 6: { shows: "1,2 15x1" } },
  },
  {
    name: "a field in a box that fits across the view but not down it",
    size: { columns: 16, rows: 13 },
    root: box(
      1,
      { scroll: "rows" },
      box(
        2,
        { scroll: "rows", height: 72 },
        box(3, { width: 160, height: 80 }),
        box(4, { scroll: "clip", height: 88 }, box(5, { scroll: "both", width: 200, height: 80 })),
      ),
    ),
    moves: [{ steps: [{ do: "scroll", id: 2, column: 1 }] }, focus(5)],
    ends: { 2: { at: at(5, 0) } },
  },
  {
    name: "a field that covers the view already",
    size: { columns: 23, rows: 10 },
    root: box(1, {}, box(2, { scroll: "rows", width: 40 }, field(3, { width: 96 }), space(4, 9))),
    start: { 2: at(0, 1) },
    moves: [focus(3)],
    ends: { 2: { at: at(0, 1) } },
  },
];

const before = (beside: readonly Box[]): Box =>
  box(
    1,
    {},
    box(
      2,
      { scroll: "rows" },
      text(3, "beta gamma beta gamma two lines"),
      box(4, { place: "fixed" }),
      box(5, { place: "relative", inset: { top: 32, left: 0 } }),
    ),
    ...beside,
  );

const UNASKED: readonly Scene[] = [
  {
    name: "a box that was scrolled before its text took fewer lines",
    size: { columns: 22, rows: 6 },
    pictures: true,
    root: before([text(6)]),
    moves: [
      { steps: [{ do: "key", key: "down" }] },
      { steps: [{ do: "resize", columns: 35, rows: 8 }] },
      { steps: [{ do: "page" }], root: before([]) },
    ],
    ends: { 2: { at: at(0) } },
  },
];

/** The app once ended on these: engine and host told apart which child a scroll box holds in place. */
const PADDED: readonly Scene[] = [
  {
    name: "one tall box behind its padding",
    size: { columns: 30, rows: 10 },
    pictures: true,
    root: box(
      1,
      {},
      box(2, { scroll: "rows", height: 64, padding: 8, frame: "border" }, space(3, 8)),
    ),
    moves: [{ steps: [{ do: "scroll", id: 2, row: 5 }] }],
    ends: { 2: { at: at(5) } },
  },
  {
    name: "a text revealed in a box that stands to the right",
    size: { columns: 22, rows: 12 },
    pictures: true,
    root: box(
      1,
      {},
      box(
        2,
        { place: "relative", inset: { left: 28 } },
        box(
          3,
          { scroll: "columns", height: 64, padding: 8, frame: "border" },
          box(4, {}, field(5), text(6)),
        ),
      ),
    ),
    moves: [{ steps: [{ do: "reveal", id: 6, block: "nearest" }] }],
    ends: { 3: { at: at(1) } },
  },
];

/** A field in a box that `translate` draws elsewhere comes into view where it is drawn. */
const MOVED: readonly Scene[] = [
  {
    name: "a field drawn a row lower than it stands",
    size: { columns: 20, rows: 10 },
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "rows", height: 64 },
        space(3, 10),
        box(4, { shift: [0, 16] }, field(5, { width: 96 })),
        space(6, 10),
      ),
    ),
    moves: [focus(5)],
    ends: { 2: { at: at(8) }, 5: { shows: "0,3 12x1" } },
  },
  {
    name: "a field drawn a row higher than it stands",
    size: { columns: 20, rows: 10 },
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "rows", height: 64 },
        space(3, 10),
        box(4, { shift: [0, -16] }, field(5, { width: 96 })),
        space(6, 10),
      ),
    ),
    start: { 2: at(16) },
    moves: [focus(5)],
    ends: { 2: { at: at(9) }, 5: { shows: "0,0 12x1" } },
  },
  {
    name: "a field drawn a column further right than it stands",
    size: { columns: 20, rows: 10 },
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "columns", width: 80, height: 32 },
        box(3, { width: 240 }, box(4, { width: 160, shift: [8, 0] }, field(5, { width: 160 }))),
      ),
    ),
    moves: [focus(5)],
    ends: { 2: { at: at(0, 1) }, 5: { shows: "0,0 10x1" } },
  },
];

export const SCENES: readonly Scene[] = [...FOCUS, ...MOVED, ...UNASKED, ...PADDED];
