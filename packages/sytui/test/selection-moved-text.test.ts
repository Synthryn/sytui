import { describe, expect, it } from "vitest";

import { TextSelectionController } from "../src/controllers/index.ts";

const frame = (rows: readonly string[]) => ({
  columns: 8,
  rows: rows.length,
  unicodeProfile: "sytui-unicode-17-narrow-v1" as const,
  spans: rows.flatMap((text, row) =>
    [...text].map((letter, column) => ({ row, column, width: 1, text: letter })),
  ),
});

describe("a finished selection when the next frame arrives", () => {
  function selected() {
    const selection = new TextSelectionController({ active: true });
    selection.setFrame(frame(["alpha", "beta"]));
    selection.dispatchPointer({ column: 0, row: 0, action: "press" });
    selection.dispatchPointer({ column: 4, row: 0, action: "move" });
    selection.dispatchPointer({ column: 4, row: 0, action: "release" });
    return selection;
  }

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
