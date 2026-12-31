import { describe, expect, it } from "vitest";
import { TextSelectionController, type TextSelectionFrame } from "../../src/controllers/index.ts";

const WIDTH = 10;
const HEIGHT = 6;
/** The rows a drag keeps beyond the screen. */
const LIMIT = 10_000;

interface Line {
  readonly id: number;
  readonly text: string;
}

const numbered = (count: number, from = 0): readonly Line[] =>
  Array.from({ length: count }, (_, at) => ({ id: from + at + 1, text: `row ${from + at}` }));

const texts = (lines: readonly Line[]): string => lines.map(({ text }) => text).join("\n");

/** A scroll area over the top of the screen, with one row below it, and a drag in it. */
function area(
  first: readonly Line[],
  { heading, footer }: { readonly heading?: string; readonly footer?: string } = {},
) {
  let lines = first;
  let offset = 0;
  const pinned = Number(heading !== undefined) + Number(footer !== undefined);
  const max = () => Math.max(0, lines.length - HEIGHT + pinned);
  const frame = (): TextSelectionFrame => {
    const shown = lines.slice(offset, offset + HEIGHT - pinned);
    if (heading !== undefined) shown.unshift({ id: 99_999, text: heading });
    if (footer !== undefined) shown.push({ id: 99_998, text: footer });
    return {
      unicodeProfile: "sytui-unicode-17-narrow-v1",
      columns: WIDTH,
      rows: HEIGHT + 1,
      spans: shown.flatMap(({ id, text }, row) =>
        Array.from(text, (character, column) => ({
          row,
          column,
          width: 1,
          text: character,
          sourceNode: String(id),
          sourceStart: column,
          sourceEnd: column + 1,
        })),
      ),
    };
  };
  const place = () => ({
    node: "area",
    column: 0,
    row: 0,
    width: WIDTH,
    height: HEIGHT,
    offset,
    max: max(),
  });
  const selection = new TextSelectionController({ active: true });
  const show = (): void => {
    const next = frame();
    if (!selection.holdDragFrame(() => next)) selection.setFrame(next);
  };
  selection.setScroller({
    at: place,
    area: place,
    scrollBy: (_node, rows) => {
      offset = Math.min(max(), Math.max(0, offset + rows));
      show();
    },
  });
  show();
  return {
    selection,
    press: (row: number, column = 0) =>
      selection.pointer({ action: "press", button: "primary", column, row }),
    move: (row: number, column: number) =>
      selection.pointer({ action: "move", button: "primary", column, row }),
    steps: (count: number) => {
      for (let step = 0; step < count; step += 1) selection.scrollDrag();
    },
    /** Changes the lines or the offset from outside the drag. */
    change: (next: readonly Line[], to: number) => {
      lines = next;
      offset = to;
      show();
    },
    offset: () => offset,
  };
}

describe("TextSelectionController dragged past its scroll area", () => {
  it("scrolls no further than the rows it keeps, and drops the oldest when they are pushed on", () => {
    const lines = numbered(LIMIT + 200);
    const drag = area(lines);
    drag.press(0);
    drag.move(HEIGHT, 9);
    drag.steps(LIMIT + 100);
    const end = drag.offset() + HEIGHT;
    expect(drag.offset()).toBe(LIMIT);
    expect(drag.selection.copy()).toBe(texts(lines.slice(0, end)));

    for (let push = 0; push < 10; push += 1) {
      drag.change(lines, drag.offset() + 2);
      drag.steps(1);
    }
    expect(drag.selection.copy()).toBe(texts(lines.slice(20, end + 20)));
  });

  it("copies a heading that stays on top once at most", () => {
    const lines = numbered(40);
    const drag = area(lines, { heading: "Heading" });
    drag.press(2);
    drag.move(HEIGHT, 9);
    drag.steps(80);
    expect(drag.selection.copy()).toBe(texts(lines.slice(1)));
  });

  it("copies nothing of a footer that stays at the bottom, in either direction", () => {
    const lines = numbered(40);
    const drag = area(lines, { footer: "Footer" });
    drag.change(lines, 35);
    drag.press(3, 5);
    drag.move(0, 0);
    drag.steps(80);
    expect(drag.selection.copy()).toBe(texts(lines.slice(0, 39)));

    drag.move(HEIGHT, 9);
    drag.steps(120);
    expect(drag.selection.copy().split("\n").at(-1)).toBe("row 39");
  });

  it("begins at the end of what scrolls when it is pressed on the footer", () => {
    const lines = numbered(40);
    const drag = area(lines, { footer: "Footer" });
    drag.change(lines, 35);
    drag.press(HEIGHT - 1, 5);
    drag.move(0, 0);
    drag.steps(80);
    expect(drag.selection.copy()).toBe(texts(lines));
  });

  it("goes on from what is shown when the text jumps by more than the screen", () => {
    const lines = numbered(60);
    const drag = area(lines);
    drag.press(1);
    drag.move(HEIGHT, 9);
    drag.steps(4);
    const seen = drag.offset() + HEIGHT;
    drag.change(lines, 40);
    drag.steps(80);
    const copied = drag.selection.copy().split("\n");
    expect(copied.slice(0, seen - 1)).toEqual(lines.slice(1, seen).map(({ text }) => text));
    expect(copied.slice(seen - 1)).toEqual(lines.slice(40).map(({ text }) => text));
  });

  it("waits out one frame of something else", () => {
    const lines = numbered(60);
    const drag = area(lines);
    drag.press(1);
    drag.move(HEIGHT, 9);
    drag.steps(4);
    const at = drag.offset();
    drag.change(lines, 50);
    drag.steps(1);
    drag.change(lines, at);
    drag.steps(200);
    expect(drag.selection.copy()).toBe(texts(lines.slice(1)));
  });

  it("starts at the next row when the row it began in is taken away", () => {
    const lines = numbered(40);
    const drag = area(lines);
    drag.press(2, 1);
    drag.move(HEIGHT, 9);
    drag.steps(1);
    drag.change([...lines.slice(0, 2), ...lines.slice(3)], 1);
    drag.steps(80);
    expect(drag.selection.copy()).toBe(texts(lines.slice(3)));
  });
});
