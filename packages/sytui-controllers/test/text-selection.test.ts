import { describe, expect, it } from "vitest";

import { TextSelectionController, type TextSelectionFrame } from "../src/text-selection.ts";

const frame: TextSelectionFrame = {
  columns: 6,
  rows: 2,
  spans: [
    { row: 0, column: 0, width: 1, text: "a" },
    { row: 0, column: 1, width: 2, text: "😀" },
    { row: 0, column: 3, width: 1, text: " " },
    { row: 0, column: 4, width: 2, text: "e\u0301" },
    { row: 1, column: 0, width: 1, text: "b" },
    { row: 1, column: 1, width: 2, text: "界" },
  ],
};

describe("TextSelectionController", () => {
  it("keeps cell selection grapheme-safe across rows and extracts visible text", () => {
    const controller = new TextSelectionController({ frame });

    controller.pointer({ action: "press", button: "primary", column: 2, row: 0 });
    controller.pointer({ action: "move", button: "primary", column: 2, row: 1 });
    controller.pointer({ action: "release", button: "primary", column: 2, row: 1 });

    expect(controller.copy()).toBe("😀 e\u0301\nb界");
    expect(controller.snapshot.selection).toEqual({
      anchor: { column: 1, row: 0 },
      extent: { column: 2, row: 1 },
    });
  });

  it("promotes repeated clicks to word and line selection", () => {
    const controller = new TextSelectionController({ frame });

    controller.pointer({ action: "press", button: "primary", column: 2, row: 0, clickCount: 2 });
    expect(controller.snapshot.granularity).toBe("word");
    expect(controller.copy()).toBe("😀");

    controller.pointer({ action: "press", button: "primary", column: 2, row: 0, clickCount: 3 });
    expect(controller.snapshot.granularity).toBe("line");
    expect(controller.copy()).toBe("a😀 e\u0301");
  });

  it("extends with shift, clears with escape, and handles keyboard copy fallback", () => {
    const controller = new TextSelectionController({ frame });
    controller.select({ column: 1, row: 0 });
    const extended = controller.keyboard({ key: "ArrowRight", modifiers: ["shift"] });
    expect(extended.selection).not.toBeNull();
    expect(controller.dispatchKeyboard({ key: "c", modifiers: ["control", "shift"] }).handled).toBe(
      true,
    );
    expect(controller.keyboard({ key: "Escape" }).hasSelection).toBe(false);
  });
});
