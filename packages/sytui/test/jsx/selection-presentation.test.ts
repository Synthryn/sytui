import { describe, expect, it } from "vitest";
import {
  sameSelectionPresentationFrame,
  type SelectionPresentationFrame,
} from "../../src/jsx/selection-presentation.ts";

function frame(): SelectionPresentationFrame {
  return {
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: 2,
    rows: 1,
    cursor: null,
    spans: [
      {
        id: "1",
        row: 0,
        column: 0,
        width: 1,
        text: "a",
        sourceNode: "7",
        sourceStart: 0,
        sourceEnd: 1,
        selectable: true,
        selected: false,
        rendererSelected: false,
        styleId: "0",
      },
    ],
    cells: [
      {
        kind: "head",
        spanId: "1",
        headOffset: null,
        selectable: true,
        selected: false,
        rendererSelected: false,
        styleId: "0",
      },
      { kind: "empty", spanId: null, headOffset: null, selectable: false, styleId: "0" },
    ],
  };
}

describe("native selection presentation content", () => {
  it("admits only local renderer highlight differences", () => {
    const before = frame();
    const after = {
      ...before,
      spans: before.spans.map((span) => ({
        ...span,
        rendererSelected: true,
        selected: true,
        styleId: "3",
      })),
      cells: before.cells.map((cell) => highlightCell(cell)),
    };
    expect(sameSelectionPresentationFrame(before, after)).toBe(true);
    expect(sameSelectionPresentationFrame(after, before)).toBe(true);
    expect(
      sameSelectionPresentationFrame(before, {
        ...after,
        cells: after.cells.map((cell) => recolorEmptyCell(cell)),
      }),
    ).toBe(false);
  });

  it("rejects same-looking text with different source ownership", () => {
    const before = frame();
    for (const change of [
      { sourceNode: "8" },
      { sourceStart: 1 },
      { sourceEnd: 2 },
      { selectable: false },
      { width: 2 },
      { column: 1 },
    ]) {
      const after = { ...before, spans: before.spans.map((span) => ({ ...span, ...change })) };
      expect(sameSelectionPresentationFrame(before, after)).toBe(false);
    }
  });

  it("rejects widget selection, cell structure, cursor and profile changes", () => {
    const before = frame();
    const alternatives: SelectionPresentationFrame[] = [
      { ...before, spans: before.spans.map((span) => ({ ...span, selected: true })) },
      { ...before, cells: before.cells.map((cell) => ({ ...cell, headOffset: 1 })) },
      { ...before, cells: before.cells.slice(0, 1) },
      { ...before, cursor: { column: 0, row: 0, visible: true, shape: "bar" } },
      { ...before, unicodeProfile: "sytui-unicode-17-cjk-wide-v1" },
    ];
    for (const after of alternatives)
      expect(sameSelectionPresentationFrame(before, after)).toBe(false);
  });
});

function highlightCell(
  cell: SelectionPresentationFrame["cells"][number],
): SelectionPresentationFrame["cells"][number] {
  return cell.kind === "head"
    ? { ...cell, rendererSelected: true, selected: true, styleId: "3" }
    : cell;
}
function recolorEmptyCell(
  cell: SelectionPresentationFrame["cells"][number],
): SelectionPresentationFrame["cells"][number] {
  return cell.kind === "empty" ? { ...cell, styleId: "4" } : cell;
}
