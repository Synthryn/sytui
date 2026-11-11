import { describe, expect, it } from "vitest";

import {
  DocumentEditorController,
  DocumentEditorInputController,
  TextInputController,
  type ControllerDispatch,
  type ControllerInput,
  type TextInputSnapshot,
} from "../../src/controllers/index.ts";

function dispatch(
  controller: TextInputController,
  input: ControllerInput,
): ControllerDispatch<TextInputSnapshot> {
  const result = controller.dispatch(input);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function pointer(
  controller: TextInputController,
  phase: "cancel" | "move" | "press" | "release",
  column = 0,
  row = 0,
  clickCount?: number,
): ControllerDispatch<TextInputSnapshot> {
  return dispatch(controller, {
    kind: "pointer",
    gesture: phase === "move" ? "drag" : "activate",
    phase,
    column,
    row,
    modifiers: [],
    ...(clickCount === undefined ? {} : { clickCount }),
  });
}

describe("TASK-124 complete editor seams", () => {
  it("keeps Unicode and whitespace word policies explicit", () => {
    const unicode = new TextInputController({ value: "foo-bar 😀", wordPolicy: "unicode" });
    expect(unicode.snapshot.wordPolicy).toBe("unicode");
    expect(unicode.selectWordAt(5)).toMatchObject({
      ok: true,
      value: { selectionStart: 4, selectionEnd: 7, selectedText: "bar" },
    });

    const whitespace = new TextInputController({ value: "foo-bar 😀", wordPolicy: "whitespace" });
    expect(whitespace.snapshot.wordPolicy).toBe("whitespace");
    expect(whitespace.selectWordAt(5)).toMatchObject({
      ok: true,
      value: { selectionStart: 0, selectionEnd: 7, selectedText: "foo-bar" },
    });
    dispatch(whitespace, { kind: "command", commandId: "input.document-home" });
    dispatch(whitespace, { kind: "command", commandId: "input.word-right" });
    expect(whitespace.snapshot.cursor).toBe(7);
  });

  it("selects complete graphemes from pointer presses and drags", () => {
    const controller = new TextInputController({
      value: "A界B\nnext",
      viewport: { width: 20, height: 2 },
    });

    pointer(controller, "press", 1);
    expect(controller.snapshot).toMatchObject({
      focused: true,
      cursor: 1,
      selectionStart: 1,
      selectionEnd: 1,
    });
    pointer(controller, "move", 4);
    expect(controller.snapshot).toMatchObject({
      selectionStart: 1,
      selectionEnd: 3,
      selectedText: "界B",
    });
    pointer(controller, "release", 3);

    pointer(controller, "press", 1, 0, 2);
    expect(controller.snapshot).toMatchObject({
      selectionStart: 1,
      selectionEnd: 2,
      selectedText: "界",
    });
  });

  it("cancels pointer drags and rejects unsafe pointer operations without mutation", () => {
    const controller = new TextInputController({
      value: "A界B",
      viewport: { width: 20, height: 1 },
    });
    pointer(controller, "press", 0);
    pointer(controller, "move", 3);
    const beforeCancel = controller.snapshot;

    expect(
      controller.dispatch({ kind: "pointer", gesture: "drag", phase: "cancel" }),
    ).toMatchObject({
      ok: true,
      value: { changed: false },
    });
    expect(controller.snapshot).toBe(beforeCancel);
    expect(
      controller.dispatch({ kind: "pointer", gesture: "drag", phase: "move", column: 2, row: 0 }),
    ).toMatchObject({
      ok: true,
      value: { changed: false },
    });
    expect(controller.snapshot).toBe(beforeCancel);

    const beforeInvalid = controller.snapshot;
    expect(
      controller.dispatch({ kind: "pointer", gesture: "drag", phase: "move", column: -1, row: 0 }),
    ).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", operation: "input.pointer" },
    });
    expect(controller.snapshot).toBe(beforeInvalid);
    expect(
      controller.dispatch({ kind: "pointer", gesture: "scroll", phase: "wheel" }),
    ).toMatchObject({
      ok: false,
      error: { operation: "input.pointer" },
    });
  });

  it("fails closed for malformed text, clipboard, composition, and selection inputs", () => {
    const controller = new TextInputController({ value: "safe" });
    expect(controller.setValue("bad\udc00")).toMatchObject({
      ok: false,
      error: { operation: "input.set-value" },
    });
    expect(controller.paste("bad\ud800")).toMatchObject({
      ok: false,
      error: { operation: "input.paste" },
    });
    expect(controller.startComposition("e\ud800")).toMatchObject({
      ok: false,
      error: { operation: "input.composition-start" },
    });
    expect(controller.setSelection(-1, 0)).toMatchObject({
      ok: false,
      error: { operation: "input.set-selection" },
    });
  });

  it("exposes direct undo and redo as one safe edit unit", () => {
    const controller = new TextInputController({ value: "draft" });
    expect(controller.setCaret(0)).toMatchObject({ ok: true });
    expect(controller.paste("😀")).toMatchObject({ ok: true, value: { value: "😀draft" } });
    expect(controller.undo()).toMatchObject({ ok: true, value: { value: "draft" } });
    expect(controller.redo()).toMatchObject({ ok: true, value: { value: "😀draft" } });
  });

  it("applies the same word policy to a bounded virtual document input", () => {
    const value = "foo-bar baz";
    const editor = new DocumentEditorController(value);
    const input = new DocumentEditorInputController({
      editor,
      cursor: 0,
      wordPolicy: "whitespace",
    });

    expect(input.snapshot.wordPolicy).toBe("whitespace");
    expect(input.dispatch({ kind: "command", commandId: "input.word-right" })).toMatchObject({
      ok: true,
      value: { snapshot: { cursor: 7 } },
    });
    expect(
      input.dispatch({ kind: "command", commandId: "input.delete-word-backward" }),
    ).toMatchObject({
      ok: true,
      value: { snapshot: { cursor: 0 } },
    });
    expect(editor.readText({ start: 0, end: 4 })).toMatchObject({
      ok: true,
      value: " baz",
    });
  });
});
