import { describe, expect, it } from "vitest";

import { TextSelectionController, type TextSelectionFrame } from "../src/text-selection.ts";

const frame: TextSelectionFrame = {
  unicodeProfile: "sytui-unicode-17-narrow-v1",
  columns: 6,
  rows: 2,
  spans: [
    { row: 0, column: 0, width: 1, text: "a" },
    { row: 0, column: 1, width: 2, text: "😀" },
    { row: 0, column: 3, width: 1, text: " " },
    { row: 0, column: 4, width: 1, text: "e\u0301" },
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

  it.each([
    { expected: "hello world", target: 1 },
    { expected: "world 界", target: 13 },
  ])("extends a repeated word click outward to $expected", ({ expected, target }) => {
    const wordFrame: TextSelectionFrame = {
      unicodeProfile: "sytui-unicode-17-narrow-v1",
      columns: 20,
      rows: 1,
      spans: [
        { row: 0, column: 0, width: 5, text: "hello" },
        { row: 0, column: 6, width: 5, text: "world" },
        { row: 0, column: 12, width: 2, text: "界" },
      ],
    };
    const controller = new TextSelectionController({ frame: wordFrame });
    controller.pointer({ action: "press", button: "primary", column: 8, row: 0, clickCount: 2 });
    controller.pointer({ action: "move", button: "primary", column: target, row: 0 });
    controller.pointer({ action: "release", button: "primary", column: target, row: 0 });
    expect(controller.copy()).toBe(expected);
  });

  it("does not navigate or copy until explicitly active and skips non-selectable cells", () => {
    const controller = new TextSelectionController({
      frame: {
        unicodeProfile: "sytui-unicode-17-narrow-v1",
        columns: 3,
        rows: 1,
        spans: [
          { row: 0, column: 0, width: 1, text: "a" },
          { row: 0, column: 1, width: 1, text: "b", selectable: false },
          { row: 0, column: 2, width: 1, text: "c" },
        ],
      },
    });
    expect(controller.dispatchKeyboard({ key: "ArrowRight" }).handled).toBe(false);
    controller.focus();
    controller.select({ column: 0, row: 0 });
    expect(controller.keyboard({ key: "ArrowRight" }).selection).toEqual({
      anchor: { column: 2, row: 0 },
      extent: { column: 2, row: 0 },
    });
    controller.blur();
    expect(controller.dispatchKeyboard({ key: "c", modifiers: ["control"] }).handled).toBe(false);
  });

  it("uses the producing Unicode profile for ambiguous grapheme widths", () => {
    const narrow = new TextSelectionController({
      frame: {
        unicodeProfile: "sytui-unicode-17-narrow-v1",
        columns: 1,
        rows: 1,
        spans: [{ row: 0, column: 0, width: 1, text: "·" }],
      },
    });
    expect(narrow.select({ column: 0, row: 0 }).selectedText).toBe("·");

    const wide = new TextSelectionController({
      frame: {
        unicodeProfile: "sytui-unicode-17-cjk-wide-v1",
        columns: 2,
        rows: 1,
        spans: [{ row: 0, column: 0, width: 2, text: "·" }],
      },
    });
    expect(wide.select({ column: 1, row: 0 }).selection).toEqual({
      anchor: { column: 0, row: 0 },
      extent: { column: 1, row: 0 },
    });
    expect(wide.copy()).toBe("·");
  });

  it("fails closed for missing or unknown Unicode profiles", () => {
    const missing = { ...frame };
    Reflect.deleteProperty(missing, "unicodeProfile");
    expect(() => new TextSelectionController({ frame: missing })).toThrow(/Unicode profile/);
    const unknown = { ...frame };
    Object.defineProperty(unknown, "unicodeProfile", {
      configurable: true,
      value: "sytui-unicode-18-narrow-v1",
    });
    expect(() => new TextSelectionController({ frame: unknown })).toThrow(/Unicode profile/);
  });

  it("rejects unbounded, overlapping, malformed, and inconsistent cell metadata", () => {
    expect(
      () =>
        new TextSelectionController({
          frame: {
            unicodeProfile: "sytui-unicode-17-narrow-v1",
            columns: 32_769,
            rows: 1,
            spans: [],
          },
        }),
    ).toThrow(/bounded dimensions/);
    expect(
      () =>
        new TextSelectionController({
          frame: {
            unicodeProfile: "sytui-unicode-17-narrow-v1",
            columns: 1_000,
            rows: 1_001,
            spans: [],
          },
        }),
    ).toThrow(/cell limit/);
    expect(
      () =>
        new TextSelectionController({
          frame: {
            unicodeProfile: "sytui-unicode-17-narrow-v1",
            columns: 1,
            rows: 65_537,
            spans: Array.from({ length: 65_537 }, (_, row) => ({
              row,
              column: 0,
              width: 1,
              text: "a",
            })),
          },
        }),
    ).toThrow(/text limit/);
    expect(
      () =>
        new TextSelectionController({
          frame: {
            unicodeProfile: "sytui-unicode-17-narrow-v1",
            columns: 2,
            rows: 1,
            spans: [
              { row: 0, column: 0, width: 2, text: "ab" },
              { row: 0, column: 1, width: 1, text: "c" },
            ],
          },
        }),
    ).toThrow(/overlapping/);
    expect(
      () =>
        new TextSelectionController({
          frame: {
            unicodeProfile: "sytui-unicode-17-narrow-v1",
            columns: 2,
            rows: 1,
            spans: [{ row: 0, column: 0, width: 2, text: "e\u0301" }],
          },
        }),
    ).toThrow(/grapheme-width/);
    expect(
      () =>
        new TextSelectionController({
          frame: {
            unicodeProfile: "sytui-unicode-17-narrow-v1",
            columns: 2,
            rows: 1,
            spans: [
              { id: "a", row: 0, column: 0, width: 1, text: "a" },
              { id: "b", row: 0, column: 1, width: 1, text: "b" },
            ],
            cells: [
              { kind: "head", spanId: "a", headOffset: null },
              { kind: "empty", spanId: null, headOffset: null },
            ],
          },
        }),
    ).toThrow(/does not match its span/);
  });
});
