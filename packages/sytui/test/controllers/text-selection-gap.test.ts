import { describe, expect, it } from "vitest";
import { TextSelectionController, type TextSelectionFrame } from "../../src/controllers/index.ts";

const [COLUMNS, ROWS, PADDING] = [40, 8, 4];
type Line = readonly [row: number, text: string, more?: { selectable?: boolean; column?: number }];
type Box = readonly [column: number, row: number, width: number, height: number];
type Cell = readonly [column: number, row: number];

const PAGE: readonly Line[] = [
  [1, "first words here"],
  [3, "second words"],
  [4, "a label", { selectable: false }],
  [5, "last line of text"],
];
const ALL: Box = [0, 0, COLUMNS, ROWS];

const frameOf = (lines: readonly Line[]): TextSelectionFrame => ({
  unicodeProfile: "sytui-unicode-17-narrow-v1",
  columns: COLUMNS,
  rows: ROWS,
  spans: lines.map(([row, text, { selectable = true, column = PADDING } = {}]) => ({
    row,
    column,
    width: text.length,
    text,
    selectable,
  })),
});

/** A mouse on a page whose boxes around every press are `boxes`. */
function mouse(lines = PAGE, boxes: readonly Box[] = [ALL]) {
  const selection = new TextSelectionController({ frame: frameOf(lines) });
  const within = boxes.map(([column, row, width, height]) => ({ column, row, width, height }));
  const send = (action: "press" | "move" | "release", [column, row]: Cell, clickCount?: number) =>
    selection.dispatchPointer({
      action,
      button: "primary",
      column,
      row,
      ...(action === "press" ? { within } : {}),
      ...(clickCount === undefined ? {} : { clickCount }),
    });
  const drag = (from: Cell, ...to: readonly Cell[]): string => {
    send("press", from);
    for (const cell of to) send("move", cell);
    send("release", to.at(-1) ?? from);
    return selection.copy();
  };
  const click = (at: Cell, count: number): string => {
    for (let index = 1; index <= count; index += 1) {
      send("press", at, index);
      send("release", at);
    }
    return selection.copy();
  };
  return { selection, send, drag, click };
}

const at = (column: number, row: number): Cell => [PADDING + column, row];

describe("a drag that starts beside selectable text", () => {
  it.each<readonly [string, Cell, Cell, string]>([
    ["a gap, up", at(8, 2), at(6, 1), "words here"],
    ["a gap, down", at(8, 2), at(5, 3), "second"],
    ["a gap, up past the end of the line", at(8, 2), at(30, 1), ""],
    ["a gap, down past the end of the line", at(8, 2), at(30, 3), "second words"],
    ["the left padding, along the line", [1, 3], at(5, 3), "second"],
    ["the left padding, up", [1, 3], at(6, 1), "words here"],
    ["past the end of a line, back", at(30, 3), at(7, 3), "words"],
    ["past the end of a line, up", at(30, 3), at(6, 1), "words here\n\nsecond words"],
    ["past the end of a line, down", at(30, 3), at(3, 5), "last"],
    ["below the last line, up", at(5, 7), at(10, 5), "of text"],
    ["below the last line, over the one before", at(5, 7), at(7, 3), "words\n\nlast line of text"],
    ["above the first line, down", at(5, 0), at(9, 1), "first word"],
    ["text that is not selectable, down", at(2, 4), at(3, 5), "last"],
    ["text that is not selectable, up", at(2, 4), at(7, 3), "words"],
    ["a gap, within the gap", at(8, 2), at(12, 2), ""],
  ])("takes the text from there to the pointer: %s", (_name, from, to, expected) => {
    expect(mouse().drag(from, to)).toBe(expected);
  });

  it("turns with the pointer and is empty again back at the start", () => {
    const run = mouse();
    expect(run.drag(at(8, 2), at(6, 1), at(5, 3))).toBe("second");
    expect(run.drag(at(8, 2), at(6, 1), at(8, 2))).toBe("");
    expect(run.selection.active).toBe(false);
  });

  it("takes whole wide characters on both sides", () => {
    const wide = mouse([
      [1, "漢字"],
      [3, "仮名"],
    ]);
    const frame = frameOf([
      [1, "漢字"],
      [3, "仮名"],
    ]);
    wide.selection.setFrame({ ...frame, spans: frame.spans.map((s) => ({ ...s, width: 4 })) });
    expect(wide.drag(at(8, 2), at(3, 1))).toBe("字");
    expect(wide.drag(at(8, 2), at(1, 3))).toBe("仮");
  });

  it("starts beside text two rows tall from either of its rows", () => {
    const run = mouse();
    const frame = frameOf([
      [1, "tall"],
      [4, "after"],
    ]);
    const spans = frame.spans.map((span) => ({ ...span, rows: 2 }));
    run.selection.setFrame({ ...frame, spans });
    for (const row of [1, 2]) {
      expect(run.drag([1, row], at(1, row))).toBe("ta");
      expect(run.drag(at(9, row), at(2, row))).toBe("ll");
    }
  });

  it("stays in the column it started in", () => {
    const right = { column: 24 };
    const columns: readonly Line[] = [
      [1, "left one"],
      [1, "right one", right],
      [3, "left two"],
      [3, "right two", right],
    ];
    const run = mouse(columns, [[22, 0, 18, ROWS], ALL]);
    expect(run.drag([23, 3], [28, 3])).toBe("right");
    expect(run.click([23, 3], 2)).toBe("right");
  });

  it("changes nothing without a box that allows it, or with no text in the boxes", () => {
    for (const boxes of [[], [[0, 2, COLUMNS, 1]]] as const) {
      const run = mouse(PAGE, boxes);
      run.selection.select({ column: PADDING, row: 1 }, "word");
      expect(run.send("press", at(8, 2)).handled).toBe(false);
      expect(run.selection.copy()).toBe("first");
    }
  });
});

describe("a click beside selectable text", () => {
  it("takes the selection away and leaves the keys to the app", () => {
    const run = mouse();
    run.drag(at(0, 1), at(4, 1));
    expect(run.selection.copy()).toBe("first");
    expect(run.click(at(8, 2), 1)).toBe("");
    expect(run.selection.snapshot).toMatchObject({ hasSelection: false, active: false });
  });

  it("extends the selection with Ctrl", () => {
    const run = mouse();
    run.drag(at(6, 1), at(8, 1));
    const [column, row] = at(30, 3);
    run.selection.dispatchPointer({
      action: "press",
      button: "primary",
      column,
      row,
      modifiers: ["ctrl"],
      within: [{ column: 0, row: 0, width: COLUMNS, height: ROWS }],
    });
    expect(run.selection.copy()).toBe("words here\n\nsecond words");
  });

  it.each<readonly [string, Cell, string, string]>([
    ["a gap", at(8, 2), "", ""],
    ["the left padding", [1, 3], "second", "second words"],
    ["past the end of a line", at(30, 3), "", "second words"],
    ["past the end of the last line", at(30, 5), "text", "last line of text"],
    ["below the last line", at(5, 7), "text", "last line of text"],
    ["above the first line", at(5, 0), "first", "first words here"],
  ])("takes the word or the line a browser takes: %s", (_name, cell, word, line) => {
    expect(mouse().click(cell, 2)).toBe(word);
    expect(mouse().click(cell, 3)).toBe(line);
  });
});

describe("a drag from a gap in a scroll area", () => {
  it("scrolls when it is held at the edge", () => {
    const run = mouse();
    const asked: number[] = [];
    const area = {
      node: "area",
      column: 0,
      row: 0,
      width: COLUMNS,
      height: ROWS,
      offset: 9,
      max: 9,
    };
    run.selection.setScroller({
      at: () => area,
      area: () => area,
      scrollBy: (_node, rows) => void asked.push(rows),
    });
    run.send("press", at(8, 2));
    run.send("move", at(2, 1));
    expect(run.selection.scrollDrag()).toBe(false);
    run.send("move", at(2, 0));
    expect(run.selection.scrollDrag()).toBe(true);
    expect(asked).toEqual([-1]);
  });
});
