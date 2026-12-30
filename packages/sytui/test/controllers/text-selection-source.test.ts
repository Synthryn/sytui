import { describe, expect, it } from "vitest";

import { TextSelectionController, type TextSelectionFrame } from "../../src/controllers/index.ts";
import { installCopyOnSelect } from "../../src/terminal-services/copy-on-select.ts";
import type { SytuiClipboard } from "../../src/capabilities.ts";

const UNICODE_PROFILE_ID = "sytui-unicode-17-narrow-v1";

type Run = Readonly<{
  node: string;
  row: number;
  column: number;
  start?: number;
  text: string;
  selectable?: boolean;
}>;

/** One span per character, as the engine reports them; a tab is drawn as four blanks. */
function frame(columns: number, rows: number, runs: readonly Run[]): TextSelectionFrame {
  const spans = runs.flatMap(({ node, row, column, start = 0, text, selectable = true }) => {
    let at = column;
    return Array.from(text, (character, index) => {
      const shown = character === "\t" ? "    " : character;
      const span = {
        row,
        column: at,
        width: shown.length,
        text: shown,
        selectable,
        sourceNode: node,
        sourceStart: start + index,
        sourceEnd: start + index + 1,
      };
      at += shown.length;
      return span;
    });
  });
  return { unicodeProfile: UNICODE_PROFILE_ID, columns, rows, spans };
}

const TEXTS: Readonly<Record<string, readonly [text: string, line: string | null]>> = {
  a: ["def f():", "line1"],
  b: ["    if x:", "line2"],
  blank: [" ", "line3"],
  c: ["\treturn ", "line4"],
  d: ["'long text here'", "line4"],
  bold: ["bold", "line5"],
  space: [" ", "line5"],
  italic: ["italic", "line5"],
  g1: ["1 ", "row1"],
  g2: ["2 ", "row2"],
  p: ["one two\nthree four", null],
  narrow: ["all if (five) or", null],
  name: ["name", "cell1"],
  value: ["value", "cell2"],
  hebrew: ["שלום abc.", null],
  phrase: ["אב one two", null],
  one: ["ראה ", "line6"],
  code: ["npm i", "line6"],
  two: [" עכשיו.", "line6"],
};

const cells: Readonly<Record<string, string>> = { name: "td1", value: "td2" };
const flows: Readonly<Record<string, string>> = { name: "tr", value: "tr" };

const textsOf = (flow: string): ReadonlyMap<string, string> =>
  new Map(
    Object.entries(TEXTS)
      .filter(([node, [, line]]) => (flows[node] ?? line ?? node) === flow)
      .map(([node, [text]]) => [node, text]),
  );

function controller(value: TextSelectionFrame): TextSelectionController {
  const selection = new TextSelectionController({ frame: value });
  selection.setSource((node) => {
    const entry = TEXTS[node];
    return entry === undefined
      ? undefined
      : {
          text: entry[0],
          line: entry[1],
          flow: flows[node] ?? entry[1] ?? node,
          texts: () => textsOf(flows[node] ?? entry[1] ?? node),
          box: null,
          cell: cells[node] ?? null,
        };
  });
  return selection;
}

function drag(
  selection: TextSelectionController,
  from: readonly [number, number],
  to: readonly [number, number],
): string {
  selection.pointer({ action: "press", button: "primary", column: from[0], row: from[1] });
  selection.pointer({ action: "move", button: "primary", column: to[0], row: to[1] });
  selection.pointer({ action: "release", button: "primary", column: to[0], row: to[1] });
  return selection.copy();
}

const code = frame(24, 7, [
  { node: "g1", row: 1, column: 1, text: "1 ", selectable: false },
  { node: "a", row: 1, column: 3, text: "def f():" },
  { node: "g2", row: 2, column: 1, text: "2 ", selectable: false },
  { node: "b", row: 2, column: 3, text: "    if x:" },
  { node: "blank", row: 3, column: 3, text: " " },
  { node: "c", row: 4, column: 3, text: "\treturn " },
  // The next run did not fit: it starts a row, then wraps after "long" and swallows the blank.
  { node: "d", row: 5, column: 3, text: "'long text" },
  { node: "d", row: 6, column: 3, start: 11, text: "here'" },
]);

/** "all if (five) or": narrow letters share a cell with their neighbours. */
const narrow = shared(["a", "ll", " if", " (f", "iv", "e) ", "or"]);

/** One text drawn a cell to each piece. */
function shared(pieces: readonly string[]): TextSelectionFrame {
  return {
    unicodeProfile: UNICODE_PROFILE_ID,
    columns: 10,
    rows: 1,
    spans: pieces.map((text, column, all) => {
      const start = all.slice(0, column).join("").length;
      return {
        row: 0,
        column,
        width: 1,
        text,
        selectable: true,
        sourceNode: "narrow",
        sourceStart: start,
        sourceEnd: start + text.length,
      };
    }),
  };
}

function doubleClick(selection: TextSelectionController, column: number): string {
  const at = { button: "primary", column, row: 0, clickCount: 2 } as const;
  selection.pointer({ ...at, action: "press" });
  selection.pointer({ ...at, action: "release" });
  return selection.copy();
}

describe("a line of right-to-left text", () => {
  // "שלום abc.": the letters stand in the order they are read in, the words from the right.
  const words = frame(12, 1, [
    { node: "hebrew", row: 0, column: 3, start: 8, text: "." },
    { node: "hebrew", row: 0, column: 4, start: 5, text: "abc" },
    { node: "hebrew", row: 0, column: 7, start: 4, text: " " },
    { node: "hebrew", row: 0, column: 8, text: "שלום" },
  ]);

  it("copies its words in the order they are read in", () => {
    expect(drag(controller(words), [3, 0], [11, 0])).toBe("שלום abc.");
    expect(drag(controller(words), [11, 0], [3, 0])).toBe("שלום abc.");
  });

  it("copies the part that is selected in the same order", () => {
    expect(drag(controller(words), [5, 0], [9, 0])).toBe("של bc");
    expect(drag(controller(words), [3, 0], [6, 0])).toBe("abc.");
  });

  it("keeps words apart whose blank has no cell and whose letters between are not selected", () => {
    const tight = frame(12, 1, [
      { node: "hebrew", row: 0, column: 4, start: 8, text: "." },
      { node: "hebrew", row: 0, column: 5, start: 5, text: "abc" },
      { node: "hebrew", row: 0, column: 8, text: "שלום" },
    ]);
    expect(drag(controller(tight), [7, 0], [9, 0])).toBe("של c");
    expect(drag(controller(tight), [4, 0], [11, 0])).toBe("שלום abc.");
  });

  it("copies one blank where the selection takes one and skips words after it", () => {
    // "one two" of "אב one two" from the left, then the blank and the word at the right.
    const line = frame(12, 1, [
      { node: "phrase", row: 0, column: 2, start: 3, text: "one two" },
      { node: "phrase", row: 0, column: 9, start: 2, text: " " },
      { node: "phrase", row: 0, column: 10, text: "אב" },
    ]);
    expect(drag(controller(line), [6, 0], [11, 0])).toBe("אב two");
  });

  it("copies elements in the order of the document", () => {
    const line = frame(20, 1, [
      { node: "two", row: 0, column: 2, start: 6, text: "." },
      { node: "two", row: 0, column: 3, start: 1, text: "עכשיו" },
      { node: "two", row: 0, column: 8, text: " " },
      { node: "code", row: 0, column: 10, text: "npm i" },
      { node: "one", row: 0, column: 16, start: 3, text: " " },
      { node: "one", row: 0, column: 17, text: "ראה" },
    ]);
    expect(drag(controller(line), [2, 0], [19, 0])).toBe("ראה npm i עכשיו.");
    expect(drag(controller(line), [10, 0], [19, 0])).toBe("ראה npm i");
  });

  it("copies the cells of a table row from the first one", () => {
    const table = frame(20, 1, [
      { node: "value", row: 0, column: 2, text: "value" },
      { node: "name", row: 0, column: 16, text: "name" },
    ]);
    expect(drag(controller(table), [2, 0], [19, 0])).toBe("name\tvalue");
  });

  /** "שלום" and "abc" as pixels draw them: from the right, two letters or a blank to a cell. */
  const drawn: TextSelectionFrame = {
    unicodeProfile: UNICODE_PROFILE_ID,
    columns: 8,
    rows: 1,
    spans: (
      [
        ["c.", 7],
        ["ab", 5],
        ["ם ", 3],
        ["לו", 1],
        ["ש", 0],
      ] as const
    ).map(([text, sourceStart], column) => ({
      row: 0,
      column,
      width: 1,
      text,
      sourceNode: "hebrew",
      sourceStart,
      sourceEnd: sourceStart + text.length,
    })),
  };

  it.each([
    [0, "abc"],
    [1, "abc"],
    [2, "שלום"],
    [3, "שלום"],
    [4, "שלום"],
  ])("takes only the word under column %i", (column, word) => {
    expect(doubleClick(controller(drawn), column)).toBe(word);
  });
});

describe("a double click where letters share a cell", () => {
  it("takes the word clicked on when it starts in the cell the word before it ends in", () => {
    const selection = controller(shared(["fo", "x", "tr", "o", "t g", "o", "lf"]));

    expect(doubleClick(selection, 5)).toBe("golf");
    expect(doubleClick(selection, 1)).toBe("foxtrot");
  });

  it("keeps the word marked when the same frame is delivered again", () => {
    const drawn = shared(["fo", "x", "tr", "o", "t g", "o", "lf"]);
    const selection = controller(drawn);
    doubleClick(selection, 5);

    selection.setFrame({ ...drawn });

    expect(selection.copy()).toBe("golf");
  });

  it("is dragged from a word into the one that shares its last cell, and back", () => {
    const selection = controller(shared(["fo", "x", "tr", "o", "t g", "o", "lf"]));
    const dragged = (from: number, to: number): string => {
      const at = { button: "primary", row: 0, clickCount: 2 } as const;
      selection.pointer({ ...at, column: from, action: "press" });
      selection.pointer({ ...at, column: to, action: "move" });
      selection.pointer({ ...at, column: to, action: "release" });
      return selection.copy();
    };

    expect(dragged(1, 5)).toBe("foxtrot golf");
    expect(dragged(5, 1)).toBe("foxtrot golf");
  });

  it("copies the blank between two elements once, drawn or swallowed by a line break", () => {
    const together = frame(20, 1, [
      { node: "bold", row: 0, column: 0, text: "bold" },
      { node: "space", row: 0, column: 4, text: " " },
      { node: "italic", row: 0, column: 5, text: "italic" },
    ]);
    const broken = frame(6, 2, [
      { node: "bold", row: 0, column: 0, text: "bold" },
      { node: "italic", row: 1, column: 0, text: "italic" },
    ]);
    expect(drag(controller(together), [0, 0], [10, 0])).toBe("bold italic");
    expect(drag(controller(broken), [0, 0], [5, 1])).toBe("bold italic");
  });

  it("copies two table cells of a row with a tab, not their padding", () => {
    const table = frame(20, 1, [
      { node: "name", row: 0, column: 0, text: "name" },
      { node: "value", row: 0, column: 10, text: "value" },
    ]);

    expect(drag(controller(table), [0, 0], [14, 0])).toBe("name\tvalue");
  });

  it.each([
    [0, "all"],
    [1, "all"],
    [2, "if"],
    [3, "five"],
    [4, "five"],
    [5, "five"],
    [6, "or"],
  ])("takes only the word under column %i", (column, word) => {
    expect(doubleClick(controller(narrow), column)).toBe(word);
  });

  it("takes whole words when it is dragged, either way", () => {
    for (const [from, to] of [
      [2, 4],
      [4, 2],
    ] as const) {
      const selection = controller(narrow);
      const at = { button: "primary", row: 0, clickCount: 2 } as const;
      selection.pointer({ ...at, action: "press", column: from });
      selection.pointer({ ...at, action: "move", column: to });
      selection.pointer({ ...at, action: "release", column: to });
      expect(selection.copy()).toBe("if (five");
    }
  });
});

describe("copied text", () => {
  it("is the source: no padding or gutter, tabs as tabs, soft wraps joined", () => {
    expect(drag(controller(code), [3, 1], [7, 6])).toBe(
      "def f():\n    if x:\n\n\treturn 'long text here'",
    );
  });

  it("starts at the pressed column of the first row", () => {
    expect(drag(controller(code), [7, 1], [9, 2])).toBe("f():\n    if");
  });

  it("keeps hard breaks and the blank a soft wrap swallowed in one text node", () => {
    const prose = frame(10, 3, [
      { node: "p", row: 0, column: 1, text: "one two" },
      { node: "p", row: 1, column: 1, start: 8, text: "three" },
      { node: "p", row: 2, column: 1, start: 14, text: "four" },
    ]);
    expect(drag(controller(prose), [1, 0], [4, 2])).toBe("one two\nthree four");
  });

  it("falls back to rows and columns when a node's text changed since the frame", () => {
    const stale = frame(10, 2, [
      { node: "p", row: 0, column: 1, text: "old txt" },
      { node: "p", row: 1, column: 1, start: 8, text: "lines" },
    ]);
    expect(drag(controller(stale), [1, 0], [5, 1])).toBe("old txt\nlines");
  });

  it("extends to the end of the line when the pointer is right of it", () => {
    expect(drag(controller(code), [3, 1], [22, 2])).toBe("def f():\n    if x:");
  });
});

const written = (): Readonly<{ texts: string[]; selection: TextSelectionController }> => {
  const texts: string[] = [];
  const clipboard: Pick<SytuiClipboard, "write"> = {
    write: (text) => {
      texts.push(text);
      return Promise.resolve({ ok: true, transport: "osc52", acceptance: "expected" });
    },
  };
  const selection = controller(code);
  installCopyOnSelect(selection, clipboard, () => true);
  return { texts, selection };
};

describe("copy on select", () => {
  const at = { button: "primary", column: 4, row: 1 } as const;

  it("leaves the clipboard alone after a click, also when the mouse reports a move in place", () => {
    const { texts, selection } = written();
    selection.pointer({ action: "press", ...at });
    selection.pointer({ action: "move", ...at });
    selection.pointer({ action: "release", ...at });
    expect(texts).toEqual([]);
  });

  it("copies a drag, a double click and a shifted click", () => {
    const { texts, selection } = written();
    drag(selection, [3, 1], [5, 1]);
    selection.pointer({ action: "press", ...at, clickCount: 2 });
    selection.pointer({ action: "release", ...at });
    selection.pointer({ action: "press", ...at, column: 9, clickCount: 1, modifiers: ["shift"] });
    selection.pointer({ action: "release", ...at, column: 9 });
    expect(texts).toEqual(["def", "def", "def f()"]);
  });
});

describe("selection boxes", () => {
  const sides = frame(20, 2, [
    { node: "old1", row: 0, column: 0, text: "one" },
    { node: "new1", row: 0, column: 10, text: "uno" },
    { node: "old2", row: 1, column: 0, text: "two" },
    { node: "new2", row: 1, column: 10, text: "dos" },
  ]);
  const boxed = (): TextSelectionController => {
    const selection = new TextSelectionController({ frame: sides });
    selection.setSource((node) => ({
      text: { old1: "one", new1: "uno", old2: "two", new2: "dos" }[node] ?? "",
      line: node,
      flow: node,
      texts: () => new Map(),
      box: node.startsWith("old") ? "old" : "new",
      cell: null,
    }));
    return selection;
  };

  it("copies and marks one side only when a drag stays in it", () => {
    const selection = boxed();
    expect(drag(selection, [0, 0], [2, 1])).toBe("one\ntwo");
    expect(selection.snapshot.selection).toMatchObject({ left: 0, right: 2 });
    expect(drag(boxed(), [10, 0], [12, 1])).toBe("uno\ndos");
  });

  it("takes both sides when a drag crosses them", () => {
    expect(drag(boxed(), [0, 0], [12, 0])).toBe("one       uno");
  });
});
