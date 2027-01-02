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
  /** The rows of the scrolls that no frame shows yet, while frames are held back. */
  let late: number[] | null = null;
  const show = (): void => {
    const next = frame();
    if (!selection.holdDragFrame(() => next)) selection.setFrame(next);
  };
  selection.setScroller({
    at: place,
    area: place,
    scrollBy: (_node, rows) => {
      if (late !== null) {
        late.push(rows);
        return;
      }
      offset = Math.min(max(), Math.max(0, offset + rows));
      show();
    },
  });
  show();
  return {
    selection,
    press: (row: number, column = 0) =>
      selection.pointer({
        action: "press",
        button: "primary",
        column,
        row,
        within: [{ column: 0, row: 0, width: WIDTH, height: HEIGHT }],
      }),
    move: (row: number, column: number) =>
      selection.pointer({ action: "move", button: "primary", column, row }),
    end: (action: "cancel" | "release", row: number, column: number) =>
      selection.pointer({ action, button: "primary", column, row }),
    /** Takes one step whose scroll stays on its way until `arrive`. */
    ask: () => {
      late = [];
      selection.scrollDrag();
    },
    arrive: () => {
      for (const rows of late ?? []) offset += rows;
      late = null;
      show();
    },
    /** What the screen shows of the selection: its first and its last cell. */
    marked: () => {
      const { anchor, extent } = selection.snapshot;
      const cell = (point: typeof anchor) =>
        point === null ? null : `${lines[offset + point.row]?.text ?? ""}|${point.column}`;
      return [cell(anchor), cell(extent)];
    },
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

/** Every second row is empty. */
const spaced = (): readonly Line[] =>
  numbered(40).map((line, at) => ({
    id: line.id,
    text: at % 2 === 0 ? `row ${at}` : "",
  }));
const rows = (...at: readonly number[]): string => at.map((row) => `row ${row}`).join("\n");
const held = (drag: ReturnType<typeof area>): string =>
  drag.selection.copy().replaceAll(/\n+/gu, "\n");

/** The lines with those from 13 to 19 empty. */
const withGap = (lines: readonly Line[]): readonly Line[] =>
  lines.map((line, at) => (at > 12 && at < 20 ? { ...line, text: "" } : line));

const FORTY = numbered(40);
const without = (gone: string): readonly Line[] => FORTY.filter(({ text }) => text !== gone);
const withRow = (at: number): readonly Line[] => [
  ...FORTY.slice(0, at),
  { id: 500, text: "new" },
  ...FORTY.slice(at),
];
const reads = (row: string, text: string): readonly Line[] =>
  FORTY.map((line) => (line.text === row ? { ...line, text } : line));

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

  describe("let go while a scroll is on its way", () => {
    const lines = numbered(40);
    /** Rows 2 to 10 are selected and row 10 is the last one shown, with one more asked for. */
    const downwards = () => {
      const drag = area(lines);
      drag.press(2);
      drag.move(HEIGHT, 9);
      drag.steps(5);
      drag.ask();
      return drag;
    };
    /** Rows 14 to 23 are selected and row 14 is the first one shown, with one more asked for. */
    const upwards = () => {
      const drag = area(lines);
      drag.change(lines, 20);
      drag.press(3, 5);
      drag.move(0, 0);
      drag.steps(6);
      drag.ask();
      return drag;
    };

    it.each(["release", "cancel"] as const)("keeps the text shown then, downwards (%s)", (end) => {
      const drag = downwards();
      drag.end(end, HEIGHT, 9);
      expect(drag.selection.copy()).toBe(texts(lines.slice(2, 11)));
      drag.arrive();
      expect(drag.selection.snapshot.dragging).toBe(false);
      expect(drag.selection.copy()).toBe(texts(lines.slice(2, 11)));
      expect(drag.marked()).toEqual(["row 6|0", "row 10|5"]);
    });

    it("keeps the text shown then, upwards", () => {
      const drag = upwards();
      drag.end("release", 0, 0);
      drag.arrive();
      expect(drag.selection.copy()).toBe(texts(lines.slice(14, 24)));
      expect(drag.marked()).toEqual(["row 18|9", "row 14|0"]);
    });

    it("keeps the text when the row it was let go on scrolls off", () => {
      const drag = downwards();
      drag.end("release", 0, 9);
      drag.arrive();
      expect(drag.selection.copy()).toBe(texts(lines.slice(2, 6)));
    });

    it("waits for the scroll past a frame that does not show it yet", () => {
      const drag = downwards();
      drag.end("release", HEIGHT, 9);
      drag.change(lines, drag.offset());
      drag.arrive();
      expect(drag.selection.copy()).toBe(texts(lines.slice(2, 11)));
    });

    it("stays on its rows when others arrive above them meanwhile", () => {
      const drag = downwards();
      drag.end("release", HEIGHT, 9);
      const longer = [...numbered(2, 100), ...lines];
      drag.change(longer, drag.offset());
      drag.change(longer, drag.offset() + 3);
      expect(drag.selection.copy()).toBe(texts(lines.slice(2, 11)));
      expect(drag.marked()).toEqual(["row 6|0", "row 10|5"]);
    });

    describe("and the frame that shows the scroll changes the text", () => {
      it.each([
        ["the row it ends on is taken away", without("row 10")],
        ["a row inside it is taken away", without("row 8")],
        ["a row comes in between", withRow(8)],
        ["a row inside it reads differently", reads("row 8", "other")],
        ["the row it ends on reads differently", reads("row 10", "other")],
      ])("is dropped when %s", (_, next) => {
        const drag = downwards();
        drag.end("release", HEIGHT, 9);
        drag.change(next, drag.offset() + 1);
        expect(drag.selection.snapshot.hasSelection).toBe(false);
        expect(drag.selection.copy()).toBe("");
      });

      it.each([
        ["taken away", without("row 15")],
        ["inserted", withRow(15)],
        ["changed", reads("row 15", "other")],
      ])("is dropped when a row inside it is %s, upwards", (_, next) => {
        const drag = upwards();
        drag.end("release", 0, 0);
        drag.change(next, drag.offset() - 1);
        expect(drag.selection.snapshot.hasSelection).toBe(false);
      });

      it.each([
        ["below it is taken away", without("row 11"), 1],
        ["below it comes in", withRow(11), 1],
        ["below it reads differently", reads("row 11", "other"), 1],
        ["above the screen is taken away", without("row 0"), 0],
      ])("stays when a row %s", (_, next, by) => {
        const drag = downwards();
        drag.end("release", HEIGHT, 9);
        drag.change(next, drag.offset() + by);
        expect(drag.selection.copy()).toBe(texts(lines.slice(2, 11)));
        expect(drag.marked()).toEqual(["row 6|0", "row 10|5"]);
      });

      it("stays when a row comes in above its first one", () => {
        const drag = area(lines);
        drag.press(3);
        drag.move(HEIGHT, 9);
        drag.ask();
        drag.end("release", HEIGHT, 9);
        drag.change(withRow(2), 1);
        expect(drag.selection.copy()).toBe(texts(lines.slice(3, 6)));
        expect(drag.marked()).toEqual(["row 3|0", "row 5|4"]);
      });
    });

    it("is dropped by a scroll that comes after it", () => {
      const drag = downwards();
      drag.end("release", HEIGHT, 9);
      drag.arrive();
      drag.change(lines, drag.offset() + 1);
      expect(drag.selection.snapshot.hasSelection).toBe(false);
    });
  });

  it("ends at the first move without a button when no release was reported", () => {
    const lines = numbered(40);
    const drag = area(lines);
    drag.press(2);
    drag.move(HEIGHT, 9);
    drag.steps(5);
    drag.selection.pointer({ action: "move", button: "none", column: 3, row: 1 });
    drag.steps(5);
    expect(drag.selection.snapshot.dragging).toBe(false);
    expect(drag.offset()).toBe(5);
    expect(drag.selection.copy()).toBe(texts(lines.slice(2, 11)));
  });

  describe("from a place beside the text", () => {
    it("takes no letter of the other side when it turns back past its start", () => {
      const drag = area(spaced());
      drag.change(spaced(), 10);
      drag.press(3, 5);
      drag.move(0, 0);
      drag.steps(6);
      expect(held(drag)).toMatch(/row 10\nrow 12$/u);
      drag.move(HEIGHT, 9);
      drag.steps(60);
      expect(held(drag)).toBe(rows(14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38));
      drag.move(0, 0);
      drag.steps(80);
      expect(held(drag)).toBe(rows(0, 2, 4, 6, 8, 10, 12));
    });

    it("is empty at its start again after it has scrolled", () => {
      const drag = area(spaced());
      drag.change(spaced(), 10);
      drag.press(3, 5);
      drag.move(0, 0);
      drag.steps(1);
      const start = 13 - drag.offset();
      drag.move(start, 7);
      expect(drag.selection.copy()).toBe("");
      expect(drag.selection.active).toBe(false);
      drag.move(start + 1, 2);
      expect(drag.selection.copy()).toBe("row");
      drag.move(start - 1, 5);
      expect(drag.selection.copy()).toBe("2");
    });

    it("turns back in a line without the letter before its start", () => {
      const lines = numbered(40, 10);
      const drag = area(lines);
      drag.change(lines, 10);
      drag.press(3, 8);
      drag.move(0, 0);
      drag.steps(1);
      drag.move(HEIGHT, 9);
      drag.steps(60);
      expect(drag.selection.copy()).toBe(texts(lines.slice(14)));
    });

    it("scrolls to text when none is shown on the side it is held at", () => {
      const lines = withGap(numbered(40));
      const drag = area(lines);
      drag.change(lines, 16);
      drag.press(2, 5);
      drag.move(0, 0);
      expect(drag.selection.copy()).toBe("");
      drag.steps(80);
      expect(held(drag)).toBe(texts(lines.slice(0, 13)));
    });
  });
});
