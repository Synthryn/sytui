import { describe, expect, it } from "vitest";
import {
  DocumentEditorController,
  DocumentEditorInputController,
  DocumentInputError,
  DocumentSource,
  MAX_DOCUMENT_WINDOW_LENGTH,
} from "../../src/controllers/index.ts";

describe("DocumentEditorInputController", () => {
  it("dispatches keyboard edits with selection and bounded undo/redo", () => {
    const editor = new DocumentEditorController("abc\ndef");
    const input = new DocumentEditorInputController({ editor, cursor: 3 });

    expect(input.dispatch({ kind: "keyboard", key: "ArrowLeft" })).toMatchObject({
      ok: true,
      value: { snapshot: { cursor: 2 } },
    });
    expect(input.dispatch({ kind: "keyboard", key: "x" })).toMatchObject({
      ok: true,
      value: { snapshot: { cursor: 3, canUndo: true } },
    });
    expect(editor.readText({ start: 0, end: 8 })).toMatchObject({ ok: true, value: "abxc\ndef" });

    expect(input.dispatch({ kind: "keyboard", key: "Backspace" })).toMatchObject({
      ok: true,
      value: { snapshot: { cursor: 2 } },
    });
    expect(editor.readText({ start: 0, end: 7 })).toMatchObject({ ok: true, value: "abc\ndef" });
    expect(input.dispatch({ kind: "keyboard", key: "z", modifiers: ["control"] })).toMatchObject({
      ok: true,
      value: { snapshot: { canRedo: true } },
    });
    expect(editor.readText({ start: 0, end: 8 })).toMatchObject({ ok: true, value: "abxc\ndef" });
    expect(input.dispatch({ kind: "keyboard", key: "y", modifiers: ["control"] })).toMatchObject({
      ok: true,
      value: { snapshot: { canUndo: true } },
    });
    expect(editor.readText({ start: 0, end: 7 })).toMatchObject({ ok: true, value: "abc\ndef" });
  });

  it("supports reversed selections and rejects undo after an unrelated edit", () => {
    const editor = new DocumentEditorController("hello world");
    const input = new DocumentEditorInputController(editor);

    expect(input.setSelection(11, 6)).toMatchObject({
      ok: true,
      value: { selectionStart: 6, selectionEnd: 11, selectedLength: 5 },
    });
    expect(input.dispatch({ kind: "keyboard", key: "!" })).toMatchObject({
      ok: true,
      value: { snapshot: { cursor: 7, selectionStart: 7, selectionEnd: 7 } },
    });
    expect(editor.readText({ start: 0, end: 7 })).toMatchObject({ ok: true, value: "hello !" });

    expect(editor.insert(0, "x")).toMatchObject({ ok: true });
    expect(input.dispatch({ kind: "keyboard", key: "z", modifiers: ["control"] })).toMatchObject({
      ok: false,
      error: { code: "stale-revision" },
    });
  });

  it("replaces complete Unicode selections with a collapsed grapheme-safe caret and one undo", () => {
    const cases = [
      { value: "ae\u0301b", start: 1, end: 3, replacement: "\u0301", expected: "a\u0301b" },
      {
        value: "x👨‍👩‍👧‍👦y",
        start: 1,
        end: "x👨‍👩‍👧‍👦".length,
        replacement: "X",
        expected: "xXy",
      },
      {
        value: "x🇦🇧🇨y",
        start: 1,
        end: "x🇦🇧".length,
        replacement: "🇨",
        expected: "x🇨🇨y",
      },
    ] as const;

    for (const { value, start, end, replacement, expected } of cases) {
      const editor = new DocumentEditorController(value);
      const input = new DocumentEditorInputController({ editor, cursor: end });
      expect(input.setSelection(start, end)).toMatchObject({ ok: true });
      const pasted = input.dispatch({
        kind: "command",
        commandId: "input.paste",
        text: replacement,
      });
      expect(pasted).toMatchObject({ ok: true, value: { snapshot: { canUndo: true } } });
      expect(editor.readText({ start: 0, end: expected.length })).toMatchObject({
        ok: true,
        value: expected,
      });
      expect(input.snapshot.selectionStart).toBe(input.snapshot.selectionEnd);
      expect(input.undo()).toMatchObject({ ok: true });
      expect(editor.readText({ start: 0, end: value.length })).toMatchObject({
        ok: true,
        value,
      });
    }
  });

  it("commits the requested caret for an identical replacement without history", () => {
    const editor = new DocumentEditorController("abc");
    const input = new DocumentEditorInputController({ editor, cursor: 3 });

    expect(input.setSelection(0, 3)).toMatchObject({ ok: true });
    const replaced = input.dispatch({
      kind: "command",
      commandId: "input.paste",
      text: "abc",
    });

    expect(replaced).toMatchObject({
      ok: true,
      value: {
        changed: false,
        snapshot: {
          revision: 0n,
          cursor: 3,
          selectionStart: 3,
          selectionEnd: 3,
          canUndo: false,
          canRedo: false,
        },
      },
    });
    expect(editor.snapshot.revision).toBe(0n);
    expect(input.undo()).toMatchObject({
      ok: true,
      value: { revision: 0n, cursor: 3, selectionStart: 3, selectionEnd: 3 },
    });
  });

  it("snaps a caret to a complete grapheme after an external same-length replacement", () => {
    for (const grapheme of ["😀", "e\u0301", "👨‍👩‍👧‍👦", "🇺🇸"]) {
      const placeholder = "x".repeat(grapheme.length);
      const editor = new DocumentEditorController(`a${placeholder}b`);
      const input = new DocumentEditorInputController({
        editor,
        cursor: 1 + Math.floor(grapheme.length / 2),
      });

      expect(editor.replace({ start: 1, end: 1 + grapheme.length }, grapheme)).toMatchObject({
        ok: true,
        value: { length: `a${placeholder}b`.length },
      });
      expect(input.snapshot.cursor).toBe(1 + grapheme.length);
      expect(input.snapshot.selectionStart).toBe(input.snapshot.cursor);
      expect(input.snapshot.selectionEnd).toBe(input.snapshot.cursor);
    }
  });

  it("expands external selections to grapheme boundaries without reversing direction", () => {
    const end = 1 + "👨‍👩‍👧‍👦".length;
    for (const { start, finish, expectedCursor } of [
      { start: 2, finish: 4, expectedCursor: end },
      { start: 4, finish: 2, expectedCursor: 1 },
    ]) {
      const editor = new DocumentEditorController("abXYcd");
      const input = new DocumentEditorInputController(editor);
      expect(input.setSelection(start, finish)).toMatchObject({ ok: true });

      expect(editor.replace({ start: 1, end: 3 }, "👨‍👩‍👧‍👦")).toMatchObject({ ok: true });
      expect(input.snapshot).toMatchObject({
        selectionStart: 1,
        selectionEnd: end,
        cursor: expectedCursor,
      });
    }
  });

  it("prepares bounded paste history before mutating the document", () => {
    const editor = new DocumentEditorController(
      DocumentSource.fromString("ab", { maxWindowLength: 2 }),
    );
    const input = new DocumentEditorInputController({ editor, cursor: 1 });

    expect(
      input.dispatch({ kind: "command", commandId: "input.paste", text: "XYZ" }),
    ).toMatchObject({
      ok: true,
      value: { snapshot: { revision: 1n, length: 5, cursor: 4, canUndo: true } },
    });
    expect(editor.snapshot).toMatchObject({ revision: 1n, length: 5 });
    expect(input.undo()).toMatchObject({
      ok: true,
      value: { revision: 2n, length: 2, cursor: 1, canUndo: false, canRedo: true },
    });
    expect(editor.readText({ start: 0, end: 2 })).toMatchObject({ ok: true, value: "ab" });
  });

  it("keeps navigation bounded for a very large virtual line", () => {
    const editor = new DocumentEditorController({
      length: MAX_DOCUMENT_WINDOW_LENGTH * 2,
      readRange: ({ start, end }) => "x".repeat(end - start),
      maxWindowLength: 128,
    });
    const input = new DocumentEditorInputController({ editor, cursor: 256 });

    expect(input.dispatch({ kind: "command", commandId: "input.line-home" })).toMatchObject({
      ok: false,
      error: { code: "limit-exceeded" },
    });
  });

  it("accepts a native final IME commit without a separate start event", () => {
    const editor = new DocumentEditorController("draft");
    const input = new DocumentEditorInputController(editor);

    expect(
      input.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "再入力",
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { cursor: 3, composition: null } } });
    expect(editor.readText({ start: 0, end: 8 })).toMatchObject({ ok: true, value: "再入力draft" });
    expect(input.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
      value: { snapshot: { cursor: 0 } },
    });
  });

  it("honors a grapheme-safe native composition cursor without requiring preedit state", () => {
    const editor = new DocumentEditorController("draft");
    const input = new DocumentEditorInputController(editor);

    expect(
      input.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "再😀入力",
        compositionCursor: 3,
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { cursor: 3 } } });
    expect(editor.readText({ start: 0, end: 10 })).toMatchObject({
      ok: true,
      value: "再😀入力draft",
    });

    expect(
      input.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "x😀",
        compositionCursor: 3,
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { cursor: 6 } } });
    expect(
      input.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "x😀",
        compositionCursor: 2,
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "invalid-input", operation: "editor-input.composition-end" },
    });
    expect(editor.readText({ start: 0, end: 13 })).toMatchObject({
      ok: true,
      value: "再😀x😀入力draft",
    });
  });

  it("keeps a bounded viewport and small-document value available to the facade bridge", () => {
    const editor = new DocumentEditorController("a\nb\nc");
    const input = new DocumentEditorInputController({
      editor,
      viewport: { topLine: 1, leftColumn: 2, width: 12, height: 3 },
    });

    expect(input.snapshot).toMatchObject({
      value: "a\nb\nc",
      viewport: { topLine: 1, leftColumn: 2, width: 12, height: 3 },
    });
    expect(input.scrollViewport(2, 4)).toMatchObject({
      ok: true,
      value: { viewport: { topLine: 2, leftColumn: 4 } },
    });
    expect(input.resizeViewport(20, 4)).toMatchObject({
      ok: true,
      value: { viewport: { topLine: 2, leftColumn: 4, width: 20, height: 4 } },
    });
    expect(input.scrollViewport(-1)).toMatchObject({
      ok: false,
      error: { operation: "editor-input.scroll-viewport" },
    });
  });

  it("moves and deletes complete grapheme clusters across the editor corpus", () => {
    const corpus = ["e\u0301", "👨‍👩‍👧‍👦", "🇺🇸", "😀"];
    for (const grapheme of corpus) {
      const editor = new DocumentEditorController(`a${grapheme}b`);
      const input = new DocumentEditorInputController({
        editor,
        cursor: 1 + grapheme.length,
      });

      expect(input.dispatch({ kind: "keyboard", key: "ArrowLeft" })).toMatchObject({
        ok: true,
        value: { snapshot: { cursor: 1 } },
      });
      expect(input.dispatch({ kind: "keyboard", key: "Delete" })).toMatchObject({
        ok: true,
        value: { snapshot: { cursor: 1 } },
      });
      expect(editor.readText({ start: 0, end: 2 })).toMatchObject({ ok: true, value: "ab" });
    }
  });

  it("rejects caret and selection offsets inside surrogate or grapheme clusters", () => {
    const graphemes = ["😀", "e\u0301", "👨‍👩‍👧‍👦", "🇺🇸"];
    for (const grapheme of graphemes) {
      const editor = new DocumentEditorController(`a${grapheme}b`);
      const input = new DocumentEditorInputController({ editor, cursor: 1 });
      expect(input.setCaret(2)).toMatchObject({
        ok: false,
        error: { code: "invalid-input" },
      });
      expect(input.setSelection(1, 2)).toMatchObject({
        ok: false,
        error: { code: "invalid-input" },
      });
      expect(() => new DocumentEditorInputController({ editor, cursor: 2 })).toThrow(
        DocumentInputError,
      );
    }
  });

  it("gates document cuts on clipboard acceptance and preserves one undo unit", () => {
    const editor = new DocumentEditorController("A😀B");
    const input = new DocumentEditorInputController({ editor, cursor: 1 });
    expect(input.setSelection(1, 3)).toMatchObject({ ok: true });
    expect(input.copy()).toEqual({ ok: true, value: "😀" });

    expect(input.cut(() => false)).toMatchObject({ ok: true, value: { selectedLength: 2 } });
    expect(editor.readText({ start: 0, end: 4 })).toMatchObject({ ok: true, value: "A😀B" });
    let throwCalls = 0;
    expect(
      input.cut(() => {
        throwCalls += 1;
        throw new Error("clipboard failed");
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "invalid-input", operation: "editor-input.cut" },
    });
    expect(throwCalls).toBe(1);
    expect(editor.readText({ start: 0, end: 4 })).toMatchObject({ ok: true, value: "A😀B" });

    let written = "";
    let writeCalls = 0;
    expect(
      input.cut((text) => {
        writeCalls += 1;
        written = text;
        return true;
      }),
    ).toMatchObject({ ok: true, value: { selectedLength: 0, canUndo: true } });
    expect(writeCalls).toBe(1);
    expect(written).toBe("😀");
    expect(editor.readText({ start: 0, end: 2 })).toMatchObject({ ok: true, value: "AB" });
    expect(input.undo()).toMatchObject({ ok: true, value: { selectedLength: 2 } });
    expect(editor.readText({ start: 0, end: 4 })).toMatchObject({ ok: true, value: "A😀B" });
  });

  it("does not cut replacement text when the clipboard writer changes the document", () => {
    const editor = new DocumentEditorController("old text");
    const input = new DocumentEditorInputController({ editor, cursor: 3 });
    expect(input.setSelection(0, 3)).toMatchObject({ ok: true });

    let calls = 0;
    const result = input.cut((text) => {
      calls += 1;
      expect(text).toBe("old");
      expect(editor.replace({ start: 0, end: 8 }, "NEW text")).toMatchObject({ ok: true });
      return true;
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "stale-revision", operation: "editor-input.cut" },
    });
    expect(calls).toBe(1);
    expect(editor.readText({ start: 0, end: 8 })).toMatchObject({ ok: true, value: "NEW text" });
    expect(input.snapshot).toMatchObject({
      revision: editor.snapshot.revision,
      cursor: 3,
      selectionStart: 0,
      selectionEnd: 3,
      selectedLength: 3,
    });
  });

  it("does not cut after the clipboard writer disposes the input", () => {
    const editor = new DocumentEditorController("old text");
    const input = new DocumentEditorInputController({ editor, cursor: 3 });
    expect(input.setSelection(0, 3)).toMatchObject({ ok: true });

    let calls = 0;
    const result = input.cut((text) => {
      calls += 1;
      expect(text).toBe("old");
      expect(input.dispose()).toMatchObject({ ok: true });
      return true;
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "disposed", operation: "editor-input.cut" },
    });
    expect(calls).toBe(1);
    expect(editor.readText({ start: 0, end: 8 })).toMatchObject({ ok: true, value: "old text" });
    expect(input.snapshot).toMatchObject({ revision: 0n, selectedLength: 3, canUndo: false });
    expect(input.undo()).toMatchObject({
      ok: false,
      error: { code: "disposed", operation: "editor-input.undo" },
    });
  });

  it("does not cut while the clipboard writer starts a composition", () => {
    const editor = new DocumentEditorController("old text");
    const input = new DocumentEditorInputController({ editor, cursor: 3 });
    expect(input.setSelection(0, 3)).toMatchObject({ ok: true });

    let calls = 0;
    let composition: ReturnType<typeof input.dispatch> | undefined;
    const result = input.cut((text) => {
      calls += 1;
      expect(text).toBe("old");
      composition = input.dispatch({ kind: "command", commandId: "input.composition-start" });
      return true;
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "invalid-input",
        operation: "editor-input.cut",
        expected: ["no active composition"],
        received: ["active composition"],
      },
    });
    expect(composition).toMatchObject({ ok: true });
    expect(calls).toBe(1);
    expect(editor.readText({ start: 0, end: 8 })).toMatchObject({ ok: true, value: "old text" });
    expect(input.snapshot).toMatchObject({
      revision: 0n,
      selectedLength: 3,
      canUndo: false,
      composition: {
        start: 0,
        end: 3,
        text: "",
        cursor: 0,
        selectionStart: 0,
        selectionEnd: 0,
      },
    });
  });

  it("rebases bounded history revisions across multiple undo and redo steps", () => {
    const editor = new DocumentEditorController("abc");
    const input = new DocumentEditorInputController(editor);

    expect(input.dispatch({ kind: "keyboard", key: "x" })).toMatchObject({ ok: true });
    expect(input.dispatch({ kind: "keyboard", key: "y" })).toMatchObject({ ok: true });
    expect(input.dispatch({ kind: "keyboard", key: "z" })).toMatchObject({ ok: true });
    expect(editor.readText({ start: 0, end: 6 })).toMatchObject({ ok: true, value: "xyzabc" });

    expect(input.undo()).toMatchObject({ ok: true, value: { canRedo: true } });
    expect(input.undo()).toMatchObject({ ok: true, value: { canRedo: true } });
    expect(input.undo()).toMatchObject({ ok: true, value: { canUndo: false } });
    expect(editor.readText({ start: 0, end: 3 })).toMatchObject({ ok: true, value: "abc" });

    expect(input.redo()).toMatchObject({ ok: true });
    expect(input.redo()).toMatchObject({ ok: true });
    expect(input.redo()).toMatchObject({ ok: true, value: { canRedo: false } });
    expect(editor.readText({ start: 0, end: 6 })).toMatchObject({ ok: true, value: "xyzabc" });
  });

  it("reports no change for a boundary movement and rejects reentrant listener edits", () => {
    const editor = new DocumentEditorController("a");
    const input = new DocumentEditorInputController(editor);
    let reentrant: ReturnType<typeof input.dispatch> | undefined;
    input.subscribe(() => {
      reentrant = input.dispatch({ kind: "keyboard", key: "x" });
    });

    expect(input.dispatch({ kind: "keyboard", key: "ArrowRight" })).toMatchObject({
      ok: true,
      value: { changed: false },
    });
    expect(reentrant).toMatchObject({
      ok: false,
      error: { code: "invalid-input", operation: "editor-input.dispatch" },
    });
    expect(editor.readText({ start: 0, end: 1 })).toMatchObject({ ok: true, value: "a" });
  });

  it("invalidates an active composition when the document changes externally", () => {
    const editor = new DocumentEditorController("draft");
    const input = new DocumentEditorInputController(editor);

    expect(input.dispatch({ kind: "command", commandId: "input.composition-start" })).toMatchObject(
      { ok: true },
    );
    expect(editor.insert(0, "x")).toMatchObject({ ok: true });
    expect(
      input.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "再入力",
      }),
    ).toMatchObject({ ok: false, error: { code: "stale-revision" } });
    expect(editor.readText({ start: 0, end: 6 })).toMatchObject({ ok: true, value: "xdraft" });
  });
});
