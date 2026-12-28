import { describe, expect, it } from "vitest";
import { TextInputController } from "../../src/controllers/index.ts";

describe("Ctrl+click in a field", () => {
  it("extends the selection from the caret, as Shift+click does", () => {
    const input = new TextInputController({
      value: "hello world",
      viewport: { width: 20, height: 1 },
    });
    const press = (column: number, modifiers: string[]) =>
      input.dispatch({
        kind: "pointer",
        phase: "press",
        gesture: "activate",
        column,
        row: 0,
        modifiers,
      });

    press(2, []);
    press(8, ["ctrl"]);

    const { selectionStart, selectionEnd } = input.snapshot;
    expect([selectionStart, selectionEnd]).toEqual([2, 8]);
  });
});
