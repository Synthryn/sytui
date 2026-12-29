import { describe, expect, it } from "vitest";
import { TextInputController } from "../../src/controllers/index.ts";

describe("Ctrl+click in a field", () => {
  it("extends the selection from the caret, as Shift+click does", () => {
    const input = new TextInputController({
      value: "hello world",
      viewport: { width: 20, height: 1 },
    });
    const click = (column: number, modifiers: readonly ("control" | "shift")[]) => {
      for (const phase of ["press", "release"] as const) {
        input.dispatch({ kind: "pointer", phase, gesture: "activate", column, row: 0, modifiers });
      }
    };

    click(2, []);
    click(8, ["control"]);

    const { selectionStart, selectionEnd } = input.snapshot;
    expect([selectionStart, selectionEnd]).toEqual([2, 8]);
  });
});
