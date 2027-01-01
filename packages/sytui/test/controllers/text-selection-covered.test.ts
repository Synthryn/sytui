import { describe, expect, it } from "vitest";
import { TextSelectionController, type TextSelectionFrame } from "../../src/controllers/index.ts";

type Covered = NonNullable<TextSelectionFrame["covered"]>[number];

/** An element at a cell of the screen, painted after those before it in `paint`. */
interface Box {
  readonly id: string;
  readonly row: number;
  readonly column?: number;
  /** An opaque box of this size; text without one covers only what its letters are on. */
  readonly size?: readonly [columns: number, rows: number];
  readonly text?: string;
  /** Where in the source the drawn text starts; the source is `source` or the text itself. */
  readonly start?: number;
  readonly source?: string;
  readonly selectable?: boolean;
  readonly masked?: boolean;
}

interface Scene {
  readonly columns?: number;
  readonly rows: number;
  /** The document: ids with a slash are inside the element before it. */
  readonly tree: readonly string[];
  readonly paint: readonly Box[];
}

const widthOf = (character: string): number => (character === "界" ? 2 : 1);

/** What the engine reports of boxes painted one after another. */
function painted({ columns = 30, rows, paint }: Scene): TextSelectionFrame {
  const cells = new Map<number, Covered>();
  const covered: Covered[] = [];
  const clear = (at: number, cover: string): void => {
    const span = cells.get(at);
    if (span === undefined) return;
    for (const [cell, other] of cells) if (other === span) cells.delete(cell);
    if (span.selectable === true) covered.push({ ...span, cover });
  };
  for (const { id, row, column = 0, size, text = "", start = 0, selectable = true } of paint) {
    const [across, down] = size ?? [0, 0];
    for (let y = row; y < row + down; y += 1)
      for (let x = column; x < column + across; x += 1) clear(y * columns + x, id);
    let at = row * columns + column;
    for (const [index, character] of Array.from(text).entries()) {
      const width = widthOf(character);
      const span = {
        row,
        column: at - row * columns,
        width,
        text: character,
        selectable,
        sourceNode: id,
        sourceStart: start + index,
        sourceEnd: start + index + 1,
      };
      for (let cell = at; cell < at + width; cell += 1) clear(cell, id);
      for (let cell = at; cell < at + width; cell += 1) cells.set(cell, span);
      at += width;
    }
  }
  return {
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns,
    rows,
    spans: [...new Set(cells.values())],
    covered,
  };
}

const parentOf = (id: string): string => (id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "");

/** The ids from the root down to `id`. */
const upwards = (id: string): string[] => {
  const ids = [id];
  while (ids[0] !== "") ids.unshift(parentOf(ids[0] ?? ""));
  return ids;
};

/** The lookup of a document, whose ids are their own paths. */
function sources({ tree, paint }: Scene) {
  const all = new Set<string>();
  for (const id of tree) for (let at = id; at !== ""; at = parentOf(at)) all.add(at);
  const order = tree.flatMap((id) => upwards(id));
  const siblings = (id: string) =>
    [...new Set(order)].filter((other) => parentOf(other) === parentOf(id) && other !== "");
  return (node: string) => {
    const box = paint.find(({ id }) => id === node);
    if (box?.text === undefined || !all.has(node)) return undefined;
    const text = box.source ?? box.text;
    const own = upwards(node);
    return {
      text,
      masked: box.masked === true,
      line: null,
      flow: node,
      texts: () => new Map([[node, text]]),
      box: null,
      cell: null,
      path: () => own.map((id) => ({ node: id, index: id === "" ? 0 : siblings(id).indexOf(id) })),
      cover: (over: string) => upwards(over).find((id) => !own.includes(id)) ?? null,
    };
  };
}

function select(scene: Scene): TextSelectionController {
  const selection = new TextSelectionController({ active: true });
  selection.setSource(sources(scene));
  selection.setFrame(painted(scene));
  return selection;
}

type Cell = readonly [column: number, row: number];

function drag(scene: Scene, [fromColumn, fromRow]: Cell, [column, row]: Cell): string {
  const selection = select(scene);
  selection.pointer({ action: "press", button: "primary", column: fromColumn, row: fromRow });
  selection.pointer({ action: "move", button: "primary", column, row });
  selection.pointer({ action: "release", button: "primary", column, row });
  return selection.copy();
}

const line = (at: number): string => `line ${at} of the text`;
const ids = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, at) => `page/l${from + at}`);
const lines: readonly Box[] = ids(1, 6).map((id, row) => ({ id, row, text: line(row + 1) }));
const all = lines.map(({ text }) => text).join("\n");

/** A box over lines 2 to 4, with words in its first row. */
const notice = (selectable: boolean): readonly Box[] => [
  { id: "page/notice", row: 1, size: [20, 3] },
  { id: "page/notice/words", row: 1, text: "a notice", selectable },
];
const withNotice = (selectable: boolean, tree = [...ids(1, 6), "page/notice/words"]): Scene => ({
  rows: 6,
  tree,
  paint: [...lines, ...notice(selectable)],
});

describe("copying text that lies under something else", () => {
  it("holds the lines under a notice, whichever way the drag went", () => {
    const end = line(1).length - 1;
    expect(drag(withNotice(false), [0, 0], [end, 5])).toBe(all);
    expect(drag(withNotice(false), [end, 5], [0, 0])).toBe(all);
  });

  it("takes only the selected part of a covered line", () => {
    const scene: Scene = {
      rows: 2,
      tree: [...ids(1, 2), "page/over"],
      paint: [...lines.slice(0, 2), { id: "page/over", row: 0, column: 5, size: [3, 2] }],
    };
    expect(drag(scene, [8, 0], [4, 1])).toBe("f the text\nline");
    expect(drag(scene, [3, 0], [9, 0])).toBe("e 1 of");
  });

  it("leaves the notice out where the document has it before or after the lines", () => {
    const end = line(1).length - 1;
    for (const tree of [
      [...ids(1, 6), "page/notice/words"],
      ["page/notice/words", ...ids(1, 6)],
    ])
      expect(drag(withNotice(true, tree), [0, 0], [end, 5])).toBe(all);
  });

  it("holds the notice where the document has it, between two selected lines", () => {
    const tree = [...ids(1, 3), "page/notice/words", ...ids(4, 6)];
    expect(drag(withNotice(true, tree), [0, 0], [line(1).length - 1, 5])).toBe(
      [line(1), line(2), line(3), "a notice", line(4), line(5), line(6)].join("\n"),
    );
  });

  it("holds the notice when the selection ends in it, and nothing else when it is all in it", () => {
    expect(drag(withNotice(true), [0, 0], [7, 1])).toBe(
      [line(1), line(2).slice(0, 8), "a notice"].join("\n"),
    );
    expect(drag(withNotice(true), [0, 1], [7, 1])).toBe("a notice");
  });

  it("holds everything when everything is selected", () => {
    const selection = select(withNotice(true));
    selection.keyboard({ key: "a", modifiers: ["control"] });
    expect(selection.copy()).toBe(`${all}\na notice`);
  });

  it("keeps two overlapping boxes apart", () => {
    const first: Box = { id: "page/a/text", row: 0, text: "first box" };
    const second: Box = { id: "page/b/text", row: 0, column: 4, text: "second box" };
    const last: Box = { id: "page/c", row: 1, text: "last" };
    const tree = [first.id, second.id, last.id];
    const scene: Scene = { rows: 2, tree, paint: [first, second, last] };
    expect(drag(scene, [0, 0], [3, 1])).toBe("first box\nsecond box\nlast");
    expect(drag(scene, [4, 0], [13, 0])).toBe("second box");
    const under: Scene = { rows: 2, tree, paint: [second, first, last] };
    expect(drag(under, [0, 0], [3, 1])).toBe("first box\nsecond box\nlast");
  });

  it("keeps a selection of the page under a dialog, and the page out of one in the dialog", () => {
    const paint: readonly Box[] = [
      ...lines,
      { id: "dialog", row: 1, column: 5, size: [12, 3] },
      { id: "dialog/title", row: 1, column: 6, text: "Title" },
      { id: "dialog/body", row: 2, column: 6, text: "Body" },
    ];
    const scene: Scene = { rows: 6, tree: [...ids(1, 6), "dialog/title", "dialog/body"], paint };
    expect(drag(scene, [0, 0], [line(1).length - 1, 5])).toBe(all);
    const inside = drag(scene, [6, 1], [9, 2]);
    expect(inside).toContain("Title");
    expect(inside).toContain("Body");
    expect(inside).not.toContain("of");
  });

  it("holds a dialog's line that is pressed three times", () => {
    const paint: readonly Box[] = [
      { id: "page", row: 0, text: "under the dialog" },
      { id: "dialog", row: 0, size: [20, 1] },
      { id: "dialog/title", row: 0, column: 6, text: "Title" },
    ];
    const selection = select({ rows: 1, tree: ["page", "dialog/title"], paint });
    selection.pointer({ action: "press", button: "primary", column: 7, row: 0, clickCount: 3 });
    expect(selection.copy()).toBe("Title");
  });

  it("holds a wide character once that the edge of the box cuts", () => {
    for (const [column, width] of [
      [0, 2],
      [2, 2],
      [1, 2],
    ] as const) {
      const scene: Scene = {
        rows: 1,
        tree: ["page/wide", "page/over"],
        paint: [
          { id: "page/wide", row: 0, text: "a界bcd" },
          { id: "page/over", row: 0, column, size: [width, 1] },
        ],
      };
      const selection = select(scene);
      selection.setSelection({ anchor: { column: 0, row: 0 }, extent: { column: 5, row: 0 } });
      expect(selection.copy()).toBe("a界bcd");
    }
  });

  it("adds no line break where a covered line only wraps", () => {
    const source = "one two three four five";
    const wrapped = ["one two", "three four", "five"].map((text, row): Box => ({
      id: "page/text",
      row,
      text,
      source,
      start: source.indexOf(text),
    }));
    const over: Box = { id: "page/over", row: 1, size: [20, 1] };
    const scene: Scene = { rows: 3, tree: ["page/text", "page/over"], paint: [...wrapped, over] };
    expect(drag(scene, [0, 0], [3, 2])).toBe(source);
  });

  it("leaves a covered password out", () => {
    const scene: Scene = {
      rows: 3,
      tree: ["page/l1", "page/secret", "page/l2", "page/over"],
      paint: [
        { id: "page/l1", row: 0, text: "name" },
        { id: "page/secret", row: 1, text: "••••", source: "1234", masked: true },
        { id: "page/l2", row: 2, text: "done" },
        { id: "page/over", row: 1, size: [10, 1] },
      ],
    };
    expect(drag(scene, [0, 0], [3, 2])).toBe("name\n\ndone");
  });

  it("marks and hits what is shown, not what is covered", () => {
    const selection = select(withNotice(false));
    selection.pointer({ action: "press", button: "primary", column: 12, row: 1 });
    expect(selection.snapshot.hasSelection).toBe(false);
  });
});

const WIDTH = 10;
const HEIGHT = 8;
const COUNT = 40;
const row = (at: number): string => `row ${at}`;
const rows = (from: number, to: number): string =>
  Array.from({ length: to - from }, (_, at) => row(from + at)).join("\n");

/** A list that scrolls under a box that stays in place. */
function list(
  over: { readonly row: number; readonly rows: number; readonly text?: string },
  from = 0,
) {
  let offset = from;
  const scene = (): Scene => ({
    columns: WIDTH,
    rows: HEIGHT + 1,
    tree: [...Array.from({ length: COUNT }, (_, at) => `page/list/r${at}`), "page/over/words"],
    paint: [
      ...Array.from({ length: HEIGHT }, (_, at): Box => ({
        id: `page/list/r${offset + at}`,
        row: at,
        text: row(offset + at),
      })),
      { id: "page/over", row: over.row, size: [WIDTH, over.rows] },
      { id: "page/over/words", row: over.row, text: over.text ?? "", selectable: true },
    ],
  });
  const max = COUNT - HEIGHT;
  const place = () => ({
    node: "page/list",
    column: 0,
    row: 0,
    width: WIDTH,
    height: HEIGHT,
    offset,
    max,
  });
  const selection = new TextSelectionController({ active: true });
  const show = (): void => {
    const now = scene();
    selection.setSource(sources(now));
    const next = painted(now);
    if (!selection.holdDragFrame(() => next)) selection.setFrame(next);
  };
  selection.setScroller({
    at: place,
    area: place,
    scrollBy: (_node, by) => {
      offset = Math.min(max, Math.max(0, offset + by));
      show();
    },
  });
  show();
  const pointer = (action: "press" | "move" | "release", [column, at]: Cell) =>
    selection.pointer({ action, button: "primary", column, row: at });
  return {
    selection,
    offset: () => offset,
    dragTo: (start: Cell, end: Cell, steps: number): string => {
      pointer("press", start);
      pointer("move", end);
      for (let step = 0; step < steps; step += 1) selection.scrollDrag();
      pointer("release", end);
      return selection.copy();
    },
  };
}

describe("a drag past the edge of a list with a box over it", () => {
  for (const text of ["", "notice"]) {
    const kind = text === "" ? "a blank box" : "a box with words";
    it(`copies the lines under ${kind} at the lower edge, and none of its words`, () => {
      const drawn = list({ row: HEIGHT - 3, rows: 3, text });
      expect(drawn.dragTo([0, 0], [WIDTH - 1, HEIGHT], 80)).toBe(rows(0, COUNT));
      expect(drawn.offset()).toBe(COUNT - HEIGHT);
    });

    it(`copies the lines under ${kind} at the upper edge, and none of its words`, () => {
      const drawn = list({ row: 0, rows: 3, text }, COUNT - HEIGHT);
      expect(drawn.dragTo([5, HEIGHT - 1], [0, 0], 80)).toBe(rows(0, COUNT));
      expect(drawn.offset()).toBe(0);
    });

    it(`copies the lines that pass under ${kind} in the middle`, () => {
      const drawn = list({ row: 3, rows: 2, text });
      expect(drawn.dragTo([0, 0], [WIDTH - 1, HEIGHT], 80)).toBe(rows(0, COUNT));
    });
  }
});
