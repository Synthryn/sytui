import { describe, expect, it } from "vitest";

import { graphemeMetrics } from "../../src/controllers/text-input-graphemes.ts";
import { visualLineRanges } from "../../src/controllers/text-input-navigation.ts";
import { TextInputController, type ControllerInput } from "../../src/controllers/index.ts";

type KeyModifier = "alt" | "control" | "meta" | "shift";

function dispatch(controller: TextInputController, input: ControllerInput): void {
  const result = controller.dispatch(input);
  if (!result.ok) throw new Error(result.error.operation);
}

function command(controller: TextInputController, commandId: string, text?: string): void {
  dispatch(controller, {
    kind: "command",
    commandId,
    ...(text === undefined ? {} : { text }),
  });
}

function key(
  controller: TextInputController,
  keyValue: string,
  modifiers: readonly KeyModifier[] = [],
): void {
  dispatch(controller, {
    kind: "keyboard",
    key: keyValue,
    modifiers,
  });
}

describe("TextInputController multiline wrapping", () => {
  it.each([
    ["ab cd", ["ab c", "d"]],
    ["a\tb", ["a\t", "b"]],
    ["ab\tc", ["ab\t", "c"]],
    ["abc\td", ["abc\t", "d"]],
  ])("matches native visual rows for %j at width four", (value, expected) => {
    const metrics = graphemeMetrics(value);
    const lines = visualLineRanges(value, metrics.boundaries, metrics.widths, 4);
    expect(lines.map((line) => value.slice(line.start, line.end))).toEqual(expected);
    expect(lines.map((line) => line.width)).toEqual([4, 1]);
    const controller = new TextInputController({
      value,
      multiline: true,
      viewport: { width: 4, height: 2 },
    });
    expect(controller.snapshot.caret.line).toBe(expected.length - 1);
    expect(controller.snapshot.value).toBe(value);
  });

  it.each([
    ["ab cdef", 5, ["ab ", "cdef"]],
    ["abcdefgh ij", 5, ["abcde", "fgh ", "ij"]],
    ["ab cd", 5, ["ab cd"]],
    ["ab\ncdef gh", 4, ["ab\n", "cdef ", "gh"]],
    ["cdef   gh", 4, ["cdef   ", "gh"]],
    ["cdef \t gh", 4, ["cdef \t ", "gh"]],
    ["cde\u3000 f", 4, ["cde\u3000 ", "f"]],
    ["cdef \u6f22", 4, ["cdef ", "\u6f22"]],
    ["cdef ghijkl", 4, ["cdef ", "ghij", "kl"]],
    ["cdef  ", 4, ["cdef  "]],
    ["cdef \ngh", 4, ["cdef \n", "gh"]],
  ])("word wrap matches native visual rows for %j at width %i", (value, width, expected) => {
    const metrics = graphemeMetrics(value);
    const rows = visualLineRanges(value, metrics.boundaries, metrics.widths, width, true);
    expect(rows.map((line) => value.slice(line.start, line.end).replace(/\n$/, ""))).toEqual(
      expected.map((row) => row.replace(/\n$/, "")),
    );
    const controller = new TextInputController({
      value,
      multiline: true,
      wordWrap: true,
      viewport: { width, height: 4 },
    });
    expect(controller.snapshot).toMatchObject({ wrap: true, wordWrap: true });
    expect(controller.snapshot.caret.line).toBe(expected.length - 1);
  });

  it("wraps and reveals a ZWJ grapheme whose join is invalidated by a combining mark", () => {
    const value = "x👶🏿̈‍👶🏿y";
    const metrics = graphemeMetrics(value);
    expect(metrics.widths).toEqual([1, 4, 1]);
    expect(
      visualLineRanges(value, metrics.boundaries, metrics.widths, 4).map((line) =>
        value.slice(line.start, line.end),
      ),
    ).toEqual(["x", "👶🏿̈‍👶🏿", "y"]);

    const controller = new TextInputController({
      value,
      multiline: true,
      viewport: { width: 4, height: 2 },
    });
    expect(controller.snapshot).toMatchObject({
      cursor: value.length,
      caret: { line: 2, column: 1 },
      viewport: { topLine: 1, width: 4, height: 2 },
    });
  });

  it("keeps hard newlines in the source while moving through soft rows", () => {
    const value = "abcdef\nxy";
    const controller = new TextInputController({
      value,
      multiline: true,
      viewport: { width: 3, height: 2 },
    });

    command(controller, "input.document-home");
    key(controller, "ArrowDown");
    expect(controller.snapshot).toMatchObject({ cursor: 3, caret: { line: 1, column: 0 } });
    key(controller, "ArrowDown");
    expect(controller.snapshot).toMatchObject({ cursor: 7, caret: { line: 2, column: 0 } });
    expect(controller.snapshot.value).toBe(value);
  });

  it("uses the selected Unicode profile for incremental wrapping and caret reveal", () => {
    const controller = new TextInputController({
      value: "a",
      multiline: true,
      unicodeProfile: "sytui-unicode-17-cjk-wide-v1",
      viewport: { width: 3, height: 1 },
    });

    command(controller, "input.insert", "··");

    expect(controller.snapshot).toMatchObject({
      value: "a··",
      cursor: 3,
      caret: { line: 1, column: 2 },
      viewport: { topLine: 1, leftColumn: 0, width: 3, height: 1 },
    });
  });

  it.each([
    ["\u001b", 4],
    ["\u0080", 6],
  ])("uses native escaped widths for text input control %j", (value, width) => {
    expect(graphemeMetrics(value).widths).toEqual([width]);
    const controller = new TextInputController({
      value,
      multiline: true,
      viewport: { width, height: 1 },
    });

    expect(controller.snapshot.caret).toEqual({ line: 0, column: width });
  });

  it("keeps a cursor at a soft-wrap boundary on the preceding native row", () => {
    const controller = new TextInputController({
      value: "abcd",
      multiline: true,
      viewport: { width: 3, height: 2 },
    });

    expect(controller.setCaret(3)).toMatchObject({ ok: true });
    expect(controller.snapshot).toMatchObject({
      cursor: 3,
      caret: { line: 0, column: 3 },
      viewport: { topLine: 0, leftColumn: 0 },
    });
  });

  it("keeps a preferred cell column and extends selection across wrapped rows", () => {
    const controller = new TextInputController({
      value: "abcdef\n12345",
      multiline: true,
      viewport: { width: 4, height: 3 },
    });

    command(controller, "input.document-home");
    key(controller, "ArrowRight");
    key(controller, "ArrowRight");
    key(controller, "ArrowDown", ["shift"]);
    key(controller, "ArrowDown", ["shift"]);

    expect(controller.snapshot.selectedText).toBe("cdef\n12");
    expect(controller.snapshot.value).toBe("abcdef\n12345");
    expect(controller.snapshot.selectionStart).toBe(2);
    expect(controller.snapshot.selectionEnd).toBe(9);
  });

  it("reflows and reveals the same source cursor after a resize", () => {
    const controller = new TextInputController({
      value: "abcdefgh",
      multiline: true,
      viewport: { width: 4, height: 2 },
    });

    command(controller, "input.document-home");
    command(controller, "input.document-end");
    expect(controller.snapshot).toMatchObject({ cursor: 8, caret: { line: 1, column: 4 } });
    expect(controller.resizeViewport(2, 2)).toMatchObject({ ok: true });
    expect(controller.snapshot).toMatchObject({
      value: "abcdefgh",
      cursor: 8,
      caret: { line: 3, column: 2 },
      viewport: { topLine: 2, leftColumn: 0, width: 2, height: 2 },
    });
  });

  it("maps pointer rows onto wrapped source ranges without mutating content", () => {
    const value = "abcdef\nxy";
    const controller = new TextInputController({
      value,
      multiline: true,
      viewport: { width: 3, height: 2 },
    });

    dispatch(controller, {
      kind: "pointer",
      gesture: "activate",
      phase: "press",
      row: 1,
      column: 1,
    });
    expect(controller.snapshot.cursor).toBe(8);
    expect(controller.snapshot.value).toBe(value);
  });

  it("maps pointer cells across a tab using its current cell column", () => {
    const controller = new TextInputController({
      value: "a\tb",
      multiline: true,
      viewport: { width: 4, height: 2 },
    });

    dispatch(controller, {
      kind: "pointer",
      gesture: "activate",
      phase: "press",
      row: 0,
      column: 2,
    });
    expect(controller.snapshot.cursor).toBe(1);
  });

  it("inserts a newline as source text through the keyboard path", () => {
    const controller = new TextInputController({ multiline: true });

    key(controller, "Enter");
    key(controller, "x");
    expect(controller.snapshot.value).toBe("\nx");
    expect(controller.snapshot.selectedText).toBe("");
  });
});

describe("TextInputController Emacs word motion", () => {
  it("moves the caret by word on alt+b and alt+f and extends with shift", () => {
    const controller = new TextInputController({ value: "ab cd ef" });
    key(controller, "b", ["alt"]);
    expect(controller.snapshot.cursor).toBe(6);
    key(controller, "b", ["alt"]);
    expect(controller.snapshot.cursor).toBe(3);
    key(controller, "f", ["alt"]);
    expect(controller.snapshot.cursor).toBe(5);
    key(controller, "b", ["alt", "shift"]);
    expect(controller.snapshot.selectedText).toBe("cd");
  });
});
