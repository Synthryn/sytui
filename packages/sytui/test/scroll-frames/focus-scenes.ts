import { PLAIN, type Box } from "./box.ts";
import type { Size } from "./session.ts";

interface Offset {
  readonly row: number;
  readonly column: number;
}

/** A page whose boxes around a field cannot all show with it, and where its focus takes it. */
export interface FocusScene {
  readonly name: string;
  readonly size: Size;
  readonly pictures: boolean;
  readonly root: Box;
  /** The element that takes the focus. */
  readonly field: number;
  /** The offsets that are not zero, before the focus and after it. */
  readonly startAt: Readonly<Record<number, Offset>>;
  readonly offsets: Readonly<Record<number, Offset>>;
  /** The cells of the field in view then: `column,row width x height`. */
  readonly shown: string;
}

const box = (id: number, own: Partial<Box>, ...children: readonly Box[]): Box => ({
  ...PLAIN,
  ...own,
  id,
  children,
});
const text = (id: number, words: string): Box => box(id, { kind: "text", text: words });

const START: Offset = { row: 0, column: 0 };

/** Where the boxes of `scene` are scrolled to before the focus. */
export const startOf =
  ({ startAt }: FocusScene) =>
  (id: number): Offset =>
    startAt[id] ?? START;

export const FOCUS_SCENES: readonly FocusScene[] = [
  {
    name: "a box that is put beside the view",
    size: { columns: 25, rows: 13 },
    pictures: false,
    field: 56,
    startAt: {},
    offsets: { 41: { row: 1, column: 21 } },
    shown: "14,0 11x3",
    root: box(
      1,
      {},
      box(
        41,
        { scroll: "rows", height: 48 },
        box(52, { padding: 8 }, text(53, "x a longer piece of text x beta gamma")),
        box(
          54,
          { flow: "row" },
          text(55, "x 漢字かな a longer piece of text é"),
          box(56, {
            place: "relative",
            inset: { left: 0, bottom: 48 },
            scroll: "rows",
            width: 84,
            height: 128,
          }),
        ),
      ),
    ),
  },
  {
    name: "a box behind a long text",
    size: { columns: 32, rows: 6 },
    pictures: true,
    field: 29,
    startAt: { 17: { row: 16, column: 0 } },
    offsets: { 17: { row: 5, column: 32 } },
    shown: "30,0 2x3",
    root: box(
      1,
      {},
      box(
        17,
        { scroll: "rows", height: 48 },
        box(
          19,
          { flow: "row", height: 80 },
          text(27, "a longer piece of text x a longer piece of text 漢字かな x é x"),
          box(29, { scroll: "both", height: 128, frame: "round" }),
        ),
        box(48, { kind: "field", text: "x" }),
        text(55, "日本 漢字かな 🙂 wide a longer piece of text beta gamma alpha x"),
        text(56, "x"),
      ),
    ),
  },
  {
    name: "a box in a frame that is out of view",
    size: { columns: 26, rows: 7 },
    pictures: false,
    field: 75,
    startAt: { 2: { row: 2, column: 0 } },
    offsets: { 2: { row: 3, column: 27 } },
    shown: "14,5 10x2",
    root: box(
      1,
      {},
      box(113, { height: 80 }),
      box(
        2,
        { scroll: "columns", flow: "row", height: 48 },
        box(
          57,
          { flow: "row", width: 72, frame: "round" },
          text(73, "🙂 wide é 漢字かな 🙂 wide 🙂 wide x é"),
          box(
            74,
            { flow: "row", padding: 8, frame: "border" },
            box(75, { scroll: "rows", width: 80, height: 48 }),
          ),
        ),
      ),
    ),
  },
  {
    name: "a box two columns beside its view",
    size: { columns: 28, rows: 13 },
    pictures: true,
    field: 43,
    startAt: {},
    offsets: { 12: { row: 7, column: 2 } },
    shown: "0,0 28x3",
    root: box(
      1,
      {},
      box(
        12,
        { scroll: "rows", height: 48 },
        text(33, "a longer piece of text a longer piece of text 🙂 wide"),
        text(35, "x"),
        box(
          36,
          {},
          text(42, "x"),
          box(43, { place: "relative", inset: { top: 48, left: 16 }, scroll: "both", height: 48 }),
        ),
      ),
    ),
  },
  {
    name: "a field wider than its view",
    size: { columns: 25, rows: 10 },
    pictures: true,
    field: 31,
    startAt: {},
    offsets: { 3: { row: 6, column: 1 } },
    shown: "1,3 5x1",
    root: box(
      1,
      {},
      box(
        3,
        { scroll: "rows", width: 56, height: 80, frame: "border" },
        text(6, "🙂 wide"),
        box(
          7,
          { height: 64, frame: "border" },
          text(30, "é x 漢字かな"),
          box(31, { kind: "field", width: 96, text: "x" }),
        ),
      ),
    ),
  },
  {
    name: "a field in a box as wide as the view",
    size: { columns: 14, rows: 14 },
    pictures: false,
    field: 19,
    startAt: { 7: { row: 27, column: 0 } },
    offsets: { 7: { row: 6, column: 3 } },
    shown: "2,2 12x1",
    root: box(
      1,
      {},
      box(
        7,
        { scroll: "rows", height: 48 },
        box(
          8,
          {
            place: "relative",
            inset: { top: 0, left: 24 },
            width: 92,
            height: 104,
            padding: 8,
            frame: "round",
          },
          text(17, "漢字かな 🙂 wide beta gamma beta gamma"),
          box(19, { kind: "field", width: 96, text: "x" }),
        ),
      ),
    ),
  },
  {
    name: "a box lifted out of a longer one",
    size: { columns: 30, rows: 9 },
    pictures: false,
    field: 37,
    startAt: {},
    offsets: { 4: { row: 1, column: 2 } },
    shown: "0,1 30x2",
    root: box(
      1,
      {},
      box(
        4,
        { scroll: "rows", height: 48 },
        text(69, "x"),
        text(70, "x"),
        text(34, "x"),
        text(35, "a longer piece of text é 漢字かな"),
        box(
          36,
          { height: 96 },
          box(37, {
            place: "relative",
            inset: { left: 16, bottom: 48 },
            scroll: "rows",
            height: 32,
          }),
        ),
      ),
    ),
  },
  {
    name: "a field beside a box that hides it",
    size: { columns: 22, rows: 8 },
    pictures: true,
    field: 26,
    startAt: { 5: { row: 32, column: 0 } },
    offsets: { 5: { row: 1, column: 40 } },
    shown: "21,4 1x4",
    root: box(
      1,
      {},
      box(
        5,
        { scroll: "rows", height: 128 },
        box(
          17,
          { width: 192, height: 72, frame: "border" },
          text(18, "x"),
          box(19, { height: 48 }),
          box(
            24,
            { flow: "row", height: 64 },
            text(25, "漢字かな 漢字かな a longer piece of text 日本 🙂 wide é 日本"),
            box(26, { kind: "field", text: "x" }),
          ),
        ),
        box(52, { kind: "field", text: "x" }),
        text(53, "x"),
        text(54, "x"),
        text(55, "x"),
        text(60, "x"),
        text(62, "x"),
        text(63, "x"),
      ),
    ),
  },
  {
    name: "a box longer than the one around it",
    size: { columns: 22, rows: 7 },
    pictures: false,
    field: 31,
    startAt: { 4: { row: 2, column: 0 } },
    offsets: { 4: { row: 2, column: 0 }, 24: { row: 7, column: 0 } },
    shown: "1,3 9x1",
    root: box(
      1,
      {},
      box(
        4,
        { scroll: "rows", height: 120 },
        text(21, "x"),
        text(23, "alpha alpha beta gamma x a longer piece of text"),
        box(
          24,
          { scroll: "rows", width: 88, height: 112, frame: "border" },
          text(28, "日本 🙂 wide beta gamma 漢字かな é 🙂 wide beta gamma"),
          box(30, { scroll: "rows", height: 96 }, box(31, { kind: "field", text: "x" })),
          text(37, "x"),
        ),
      ),
    ),
  },
  {
    name: "a box that is cut in both directions",
    size: { columns: 16, rows: 13 },
    pictures: true,
    field: 66,
    startAt: { 49: { row: 0, column: 1 } },
    offsets: { 49: { row: 5, column: 0 } },
    shown: "0,0 16x5",
    root: box(
      1,
      { scroll: "rows" },
      box(
        49,
        { scroll: "rows", height: 72 },
        box(58, { flow: "row", height: 48 }, text(59, "x é alpha 漢字かな")),
        text(62, "x"),
        text(63, "x"),
        box(
          64,
          { scroll: "clip", height: 88 },
          box(66, { scroll: "both", width: 200, height: 80 }),
        ),
      ),
      box(28, { flow: "row" }, text(35, "x 日本 🙂 wide x alpha 🙂 wide")),
    ),
  },
  {
    name: "a field that hangs out of a low box below it",
    size: { columns: 22, rows: 14 },
    pictures: false,
    field: 27,
    startAt: {},
    offsets: { 5: { row: 2, column: 0 } },
    shown: "0,6 19x1",
    root: box(
      1,
      {},
      box(
        5,
        { scroll: "rows", height: 112 },
        text(6, "é alpha 漢字かな 漢字かな"),
        text(19, "é beta gamma é 日本 beta gamma alpha é"),
        text(20, "a longer piece of text a longer piece of text alpha 漢字かな"),
        box(
          21,
          { height: 32, frame: "border", shift: [-16, -16] },
          text(26, "x"),
          box(27, { kind: "field", text: "x" }),
        ),
      ),
    ),
  },
  {
    name: "a box that hangs out of a low one",
    size: { columns: 30, rows: 7 },
    pictures: false,
    field: 22,
    startAt: {},
    offsets: { 5: { row: 8, column: 0 } },
    shown: "0,0 16x7",
    root: box(
      1,
      { scroll: "both" },
      box(
        4,
        { height: 104, shift: [-8, -16] },
        box(
          5,
          { scroll: "rows", width: 144, height: 120 },
          text(17, "alpha x 🙂 wide a longer piece of text"),
          text(19, "a longer piece of text 漢字かな 🙂 wide é 日本"),
          text(20, "x"),
          box(21, { height: 32, frame: "round" }, box(22, { scroll: "rows", height: 136 })),
        ),
      ),
    ),
  },
  {
    name: "a box in a clipped one, in one too long to show",
    size: { columns: 16, rows: 9 },
    pictures: false,
    field: 31,
    startAt: {},
    offsets: { 1: { row: 10, column: 0 } },
    shown: "1,4 14x2",
    root: box(
      1,
      { scroll: "rows" },
      text(139, "x"),
      text(145, "beta gamma é beta gamma a longer piece of text"),
      text(151, "alpha 漢字かな 🙂 wide alpha beta gamma"),
      box(
        2,
        { frame: "round" },
        text(26, "beta gamma x 漢字かな a longer piece of text x é 🙂 wide"),
        box(
          28,
          { scroll: "clip", flow: "column-reverse", height: 96 },
          box(29, { height: 80 }),
          box(31, { place: "sticky", inset: { top: 16 }, scroll: "rows", height: 72 }),
        ),
      ),
      box(
        37,
        { height: 80 },
        box(94, { height: 112 }),
        text(99, "a longer piece of text x 🙂 wide alpha 🙂 wide 漢字かな é"),
        box(101, { place: "relative", inset: { top: 48 } }, text(102, "x")),
      ),
    ),
  },
  {
    name: "a box that sticks above the one that clips it",
    size: { columns: 16, rows: 9 },
    pictures: false,
    field: 31,
    startAt: {},
    offsets: { 2: { row: 13, column: 0 } },
    shown: "1,4 11x2",
    root: box(
      1,
      {},
      box(
        2,
        { scroll: "rows", height: 144 },
        box(3, { height: 256 }),
        box(
          28,
          { scroll: "clip", flow: "column-reverse", height: 96, frame: "border" },
          box(29, { height: 80 }),
          box(31, { place: "sticky", inset: { top: 16 }, scroll: "rows", width: 88, height: 72 }),
          box(33, { height: 16 }),
        ),
        box(37, { height: 160 }),
      ),
    ),
  },
  {
    name: "a box whose padding leaves no row for it",
    size: { columns: 30, rows: 9 },
    pictures: false,
    field: 42,
    startAt: {},
    offsets: { 37: { row: 7, column: 0 }, 41: { row: 1, column: 0 } },
    shown: "2,1 26x2",
    root: box(
      1,
      {},
      box(
        37,
        { scroll: "rows", height: 48 },
        box(38, { height: 112 }),
        box(
          41,
          { scroll: "both", height: 64, padding: 8, frame: "border" },
          box(42, { scroll: "rows", frame: "border" }),
        ),
      ),
    ),
  },
  {
    name: "a box whose padding leaves no row for it, with pictures",
    size: { columns: 19, rows: 9 },
    pictures: true,
    field: 28,
    startAt: {},
    offsets: { 4: { row: 1, column: 0 }, 27: { row: 1, column: 0 } },
    shown: "2,1 15x2",
    root: box(
      1,
      {},
      box(
        4,
        { scroll: "rows", height: 48 },
        box(26, { kind: "field" }),
        box(
          27,
          { scroll: "rows", height: 48, padding: 8, frame: "round" },
          box(28, { scroll: "rows", height: 96 }),
        ),
      ),
    ),
  },
  {
    name: "a wide box whose padding leaves no row for it",
    size: { columns: 15, rows: 8 },
    pictures: true,
    field: 14,
    startAt: { 1: { row: 0, column: 2 } },
    offsets: { 9: { row: 0, column: 1 } },
    shown: "0,1 15x1",
    root: box(
      1,
      { scroll: "both" },
      box(
        9,
        { scroll: "rows" },
        box(
          10,
          { scroll: "rows", width: 200, height: 32, padding: 8 },
          box(14, { kind: "field", text: "x" }),
        ),
      ),
      box(5, { width: 136 }),
    ),
  },
  {
    name: "a box too wide to show, out of view itself",
    size: { columns: 22, rows: 14 },
    pictures: false,
    field: 27,
    startAt: { 3: { row: 7, column: 0 } },
    offsets: { 3: { row: 1, column: 0 }, 4: { row: 6, column: 0 } },
    shown: "0,3 12x1",
    root: box(
      1,
      {},
      box(
        3,
        { scroll: "columns", width: 160, height: 96 },
        box(
          4,
          { scroll: "rows", width: 168, height: 80, shift: [-8, 16] },
          box(6, {}, box(13, { height: 128 })),
          box(
            20,
            { scroll: "columns", width: 196, padding: 8 },
            box(27, { kind: "field", width: 96 }),
          ),
        ),
        box(42, { height: 128 }),
      ),
    ),
  },
  {
    name: "a clipped field that is drawn in view",
    size: { columns: 19, rows: 8 },
    pictures: true,
    field: 83,
    startAt: {},
    offsets: {},
    shown: "none hidden",
    root: box(
      1,
      { scroll: "both" },
      box(95, { height: 48 }),
      box(2, { height: 64 }),
      text(75, "alpha 日本 🙂 wide x 日本"),
      box(
        76,
        { flow: "row" },
        box(
          77,
          {},
          text(78, "漢字かな 日本"),
          box(
            79,
            { place: "relative", inset: { top: -8, left: 16 } },
            text(80, "🙂 wide 🙂 wide 漢字かな é 漢字かな 日本"),
            box(
              81,
              {
                place: "absolute",
                inset: { left: -8, bottom: -16 },
                scroll: "clip",
                flow: "row-reverse",
                width: 200,
                height: 112,
                padding: 8,
                frame: "border",
                shift: [-16, -16],
              },
              text(82, "alpha alpha"),
              box(83, { kind: "field", width: 96 }),
            ),
            box(84, { kind: "line", flow: "block" }),
            box(85, {}, box(87, { kind: "line", flow: "block" })),
          ),
        ),
      ),
    ),
  },
];
