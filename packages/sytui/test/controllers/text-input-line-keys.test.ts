import { describe, expect, it } from "vitest";

import { TextInputController } from "../../src/controllers/index.ts";

type KeyModifier = "alt" | "control" | "meta" | "shift";

const TEXT = "line one\nline two is longer\nthree";
const SECOND = { start: 9, end: 27 };

function editor(cursor: number, options: { value?: string; width?: number } = {}) {
  const controller = new TextInputController({
    value: options.value ?? TEXT,
    multiline: true,
    viewport: { width: options.width ?? 40, height: 6 },
  });
  const press = (key: string, ...modifiers: readonly KeyModifier[]): void => {
    const result = controller.dispatch({ kind: "keyboard", key, modifiers });
    if (!result.ok) throw new Error(result.error.operation);
  };
  controller.dispatch({ kind: "command", commandId: "input.document-home" });
  for (let step = 0; step < cursor; step += 1) press("ArrowRight");
  expect(controller.snapshot.cursor).toBe(cursor);
  return { controller, press };
}

describe("line keys of a multi-line input", () => {
  it.each([
    ["Home", [], SECOND.start],
    ["End", [], SECOND.end],
    ["a", ["control"], SECOND.start],
    ["e", ["control"], SECOND.end],
    ["Home", ["control"], 0],
    ["End", ["control"], TEXT.length],
    ["Home", ["meta"], 0],
    ["End", ["meta"], TEXT.length],
  ] as const)("%s %j moves the caret to %i", (key, modifiers, expected) => {
    const { controller, press } = editor(14);
    press(key, ...modifiers);
    expect(controller.snapshot.cursor).toBe(expected);
  });

  it("shift selects to the end of the line only", () => {
    const { controller, press } = editor(14);
    press("Home", "shift");
    expect(controller.snapshot).toMatchObject({ selectionStart: SECOND.start, selectionEnd: 14 });
    press("End", "shift");
    expect(controller.snapshot).toMatchObject({ selectionStart: 14, selectionEnd: SECOND.end });
  });

  it("acts on the visual row of a wrapped line, and pressing again stays there", () => {
    const { controller, press } = editor(8, { value: "abcdefghij", width: 4 });
    press("ArrowLeft");
    press("Home");
    press("Home");
    expect(controller.snapshot.cursor).toBe(4);
    press("End");
    expect(controller.snapshot.cursor).toBe(8);
  });

  it("leaves a selection for the line of the caret, not for the selection's own edge", () => {
    const { controller, press } = editor(14);
    press("ArrowRight", "shift");
    press("ArrowRight", "shift");
    press("Home");
    expect(controller.snapshot).toMatchObject({
      cursor: SECOND.start,
      selectionStart: SECOND.start,
      selectionEnd: SECOND.start,
    });
  });
});
