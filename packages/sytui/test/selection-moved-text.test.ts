import { describe, expect, it } from "vitest";

import { TextSelectionController } from "../src/controllers/index.ts";

const frame = (rows: readonly string[]) => ({
  columns: 8,
  rows: rows.length,
  unicodeProfile: "sytui-unicode-17-narrow-v1" as const,
  spans: rows.flatMap((text, row) =>
    Array.from(text).map((letter, column) => ({ row, column, width: 1, text: letter })),
  ),
});

function selected() {
  const selection = new TextSelectionController({ active: true });
  selection.setFrame(frame(["alpha", "beta"]));
  selection.dispatchPointer({ column: 0, row: 0, action: "press" });
  selection.dispatchPointer({ column: 4, row: 0, action: "move" });
  selection.dispatchPointer({ column: 4, row: 0, action: "release" });
  return selection;
}

describe("a finished selection when the next frame arrives", () => {
  it("stays while the marked text stays", () => {
    const selection = selected();
    selection.setFrame(frame(["alpha", "gamma"]));
    expect(selection.snapshot.selectedText).toBe("alpha");
  });

  it("is dropped when other text moves under it", () => {
    const selection = selected();
    selection.setFrame(frame(["beta", "gamma"]));
    expect(selection.snapshot.hasSelection).toBe(false);
  });
});

describe("text drawn two rows tall", () => {
  const heading = {
    ...frame(["head", "", "body", ""]),
    spans: frame(["head", "", "body", ""]).spans.map((span) => ({
      ...span,
      rows: span.row === 0 ? 2 : 1,
    })),
  };

  it.each([0, 1])("is selected by a drag along its row %i", (row) => {
    const selection = new TextSelectionController({ active: true });
    selection.setFrame(heading);
    const press = selection.dispatchPointer({ column: 0, row, action: "press" });
    selection.dispatchPointer({ column: 3, row, action: "move" });
    selection.dispatchPointer({ column: 3, row, action: "release" });
    expect(press.handled).toBe(true);
    expect(selection.snapshot.selectedText).toBe("head");
  });

  it("does not reach the blank row below other text", () => {
    const selection = new TextSelectionController({ active: true });
    selection.setFrame(heading);
    expect(selection.dispatchPointer({ column: 0, row: 3, action: "press" }).handled).toBe(false);
  });
});
