import { describe, expect, it } from "vitest";

import { TextInputController } from "../../src/controllers/text-input.ts";

describe("the caret at a soft wrap", () => {
  const atSecondRow = () => {
    const controller = new TextInputController({
      value: "abcdefgh",
      multiline: true,
      viewport: { width: 3, height: 3 },
    });
    controller.setCaret(1);
    controller.dispatch({ kind: "command", commandId: "input.down" });
    return controller;
  };

  it("goes down to column 0 and stays on that row", () => {
    const controller = atSecondRow();
    controller.dispatch({ kind: "command", commandId: "input.home" });
    controller.dispatch({ kind: "command", commandId: "input.down" });
    expect(controller.snapshot.caret).toEqual({ line: 2, column: 0 });
  });

  it("shows Left onto a wrap offset at the start of the lower row", () => {
    const controller = atSecondRow();
    controller.dispatch({ kind: "command", commandId: "input.left" });
    expect(controller.snapshot.caret).toEqual({ line: 1, column: 0 });
  });
});
