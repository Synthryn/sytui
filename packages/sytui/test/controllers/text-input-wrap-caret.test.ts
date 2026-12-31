import { describe, expect, it } from "vitest";

import { TextInputController } from "../../src/controllers/text-input.ts";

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

const wordField = (value: string, width = 4) =>
  new TextInputController({
    value,
    multiline: true,
    wordWrap: true,
    viewport: { width, height: 4 },
  });

const run = (controller: TextInputController, ...commands: string[]) => {
  for (const command of commands) {
    controller.dispatch({ kind: "command", commandId: `input.${command}` });
  }
  const { cursor, caret } = controller.snapshot;
  return [cursor, caret.line, caret.column];
};

describe("the caret at a soft wrap", () => {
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

describe("the blanks that hang past the end of a word-wrapped row", () => {
  it("are passed one by one, with the caret at the end of the row", () => {
    const controller = wordField("cdef  gh");
    controller.setCaret(4);
    expect(run(controller, "right")).toEqual([5, 0, 4]);
    // The start of the word is the start of its row.
    expect(run(controller, "right")).toEqual([6, 1, 0]);
    expect(run(controller, "right")).toEqual([7, 1, 1]);
    expect(run(controller, "left", "left")).toEqual([5, 0, 4]);
    expect(run(controller, "left", "left")).toEqual([3, 0, 3]);
  });

  it("end their row for End, and Home goes to the first letter of the row", () => {
    const controller = wordField("cdef  gh");
    controller.setCaret(1);
    expect(run(controller, "end")).toEqual([6, 0, 4]);
    expect(run(controller, "home")).toEqual([0, 0, 0]);
    expect(run(controller, "down")).toEqual([6, 1, 0]);
    expect(run(controller, "end")).toEqual([8, 1, 2]);
  });

  it("do not widen the row for Up and Down", () => {
    const controller = wordField("cdef    ghij");
    controller.setCaret(12);
    expect(run(controller, "up")).toEqual([4, 0, 4]);
    expect(run(controller, "down")).toEqual([12, 1, 4]);
    const wide = wordField("cde\u3000 ghij");
    wide.setCaret(9);
    expect(run(wide, "up")).toEqual([3, 0, 3]);
  });

  it("are selected and copied with the words around them", () => {
    const controller = wordField("cdef  gh");
    controller.setSelection(3, 7);
    expect(controller.copy()).toMatchObject({ ok: true, value: "f  g" });
  });

  it("stay on the row they are typed at", () => {
    const controller = wordField("");
    controller.dispatch({ kind: "command", commandId: "input.insert", text: "cdef " });
    expect(run(controller)).toEqual([5, 0, 4]);
    controller.dispatch({ kind: "command", commandId: "input.insert", text: "g" });
    expect(run(controller)).toEqual([6, 1, 1]);
  });
});
