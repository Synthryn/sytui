import { describe, expect, it } from "vitest";
import { TerminalSurfaceController } from "../../src/components/terminal-surface/terminal-surface-controller.ts";
import {
  MAX_TERMINAL_SURFACE_POINTER_CAPTURES,
  type TerminalSurfaceFrame,
} from "../../src/components/terminal-surface/terminal-surface-types.ts";

const DIGEST = "0".repeat(64);

function frame(): TerminalSurfaceFrame {
  return {
    cells: [
      { kind: "head", spanId: "10" },
      { kind: "head", spanId: "11" },
      { kind: "empty", linkId: null, styleId: "1" },
      { kind: "empty", linkId: null, styleId: "1" },
      { kind: "head", spanId: "12" },
      { kind: "head", spanId: "13" },
      { kind: "empty", linkId: null, styleId: "1" },
      { kind: "empty", linkId: null, styleId: "1" },
    ],
    columns: 4,
    cursor: { column: 1, row: 1, shape: "bar", visible: true },
    frameHash: DIGEST,
    frameId: "1",
    links: [],
    rows: 2,
    sceneRevision: "1",
    spans: [
      {
        id: "10",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 0,
        styleId: "1",
        text: "A",
        width: 1,
        hitOwner: "9",
      },
      {
        id: "11",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 1,
        styleId: "1",
        text: "B",
        width: 1,
        hitOwner: null,
      },
      {
        id: "12",
        linkId: null,
        row: 1,
        semanticOwner: "3",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 0,
        styleId: "1",
        text: "C",
        width: 1,
        hitOwner: null,
      },
      {
        id: "13",
        linkId: null,
        row: 1,
        semanticOwner: "3",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 1,
        styleId: "1",
        text: "D",
        width: 1,
        hitOwner: null,
      },
    ],
    spec: { contractId: "CellFrame", revision: "0.6" },
    styles: [{ attributes: ["bold"], background: "default", foreground: "cyan", id: "1" }],
    themeProfileHash: DIGEST,
    unicodeProfileHash: DIGEST,
  };
}

function unicodeFrame(): TerminalSurfaceFrame {
  return {
    ...frame(),
    cells: [
      { kind: "head", spanId: "20" },
      { kind: "continuation", spanId: "20", headOffset: 1 },
      { kind: "head", spanId: "21" },
      { kind: "head", spanId: "22" },
      { kind: "continuation", spanId: "22", headOffset: 1 },
      { kind: "head", spanId: "23" },
      { kind: "continuation", spanId: "23", headOffset: 1 },
    ],
    columns: 7,
    cursor: null,
    rows: 1,
    spans: [
      {
        id: "20",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 0,
        styleId: "1",
        text: "😀",
        width: 2,
        hitOwner: null,
      },
      {
        id: "21",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 2,
        styleId: "1",
        text: "e\u0301",
        width: 1,
        hitOwner: null,
      },
      {
        id: "22",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 3,
        styleId: "1",
        text: "界",
        width: 2,
        hitOwner: null,
      },
      {
        id: "23",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 5,
        styleId: "1",
        text: "·",
        width: 2,
        hitOwner: null,
      },
    ],
  };
}

function firstInput(inputs: readonly Uint8Array[]): Uint8Array {
  const input = inputs.at(0);
  if (input === undefined) throw new Error("missing child input");
  return input;
}

function firstStyle(value: TerminalSurfaceFrame): TerminalSurfaceFrame["styles"][number] {
  const style = value.styles.at(0);
  if (style === undefined) throw new Error("missing child style");
  return style;
}

describe("TerminalSurfaceController", () => {
  it.each([
    [1, "😀"],
    [2, "e\u0301"],
    [4, "界"],
  ] as const)(
    "copies the complete grapheme intersecting scrollback cell %i",
    (column, expected) => {
      const controller = new TerminalSurfaceController({
        scrollback: ["😀e\u0301界x"],
        selection: { anchor: { column, row: 0 }, extent: { column, row: 0 } },
      });

      expect(controller.copy()).toBe(expected);
    },
  );

  it("keeps reversed selections whole across scrollback and CellFrame rows", () => {
    const controller = new TerminalSurfaceController({
      frame: unicodeFrame(),
      scrollback: ["😀e\u0301界x"],
      selection: { anchor: { column: 4, row: 1 }, extent: { column: 1, row: 0 } },
    });

    expect(controller.copy()).toBe("😀e\u0301界x\n😀e\u0301界");
  });

  it("uses CellFrame span width for an ambiguous wide grapheme continuation cell", () => {
    const controller = new TerminalSurfaceController({
      frame: unicodeFrame(),
      selection: { anchor: { column: 6, row: 0 }, extent: { column: 6, row: 0 } },
    });

    expect(controller.copy()).toBe("·");
    controller.setSelection({ anchor: { column: 6, row: 0 }, extent: { column: 5, row: 0 } });
    expect(controller.copy()).toBe("·");
  });

  it("keeps viewport, scrollback, selection, copy, focus, input, resize, and cursor isolated", () => {
    const inputs: Uint8Array[] = [];
    const sizes: { readonly columns: number; readonly rows: number }[] = [];
    let cleanups = 0;
    const sourceFrame = frame();
    const controller = new TerminalSurfaceController({
      frame: sourceFrame,
      scrollback: ["old"],
      columns: 2,
      rows: 2,
      focused: true,
      selection: { anchor: { column: 0, row: 1 }, extent: { column: 1, row: 2 } },
      onInput: (bytes) => inputs.push(bytes),
      onResize: (size) => sizes.push(size),
      onCleanup: () => {
        cleanups += 1;
      },
    });

    expect(controller.snapshot.cursor).toMatchObject({ column: 1, row: 1, visible: true });
    expect(Object.isFrozen(controller.snapshot.frame)).toBe(true);
    expect(Object.isFrozen(controller.snapshot.frame?.styles)).toBe(true);
    Reflect.set(firstStyle(sourceFrame), "foreground", "red");
    expect(controller.snapshot.frame?.styles[0]?.foreground).toBe("cyan");
    expect(controller.scrollTo(99, 99).viewport).toMatchObject({
      offsetColumn: 2,
      offsetRow: 1,
    });
    expect(controller.copy()).toBe("AB\nCD");
    expect(controller.input("x")).toBe(1);
    expect(Array.from(firstInput(inputs))).toEqual([120]);

    expect(controller.resize(3, 1).viewport).toMatchObject({
      columns: 3,
      rows: 1,
      offsetColumn: 1,
      offsetRow: 1,
    });
    expect(sizes).toEqual([{ columns: 3, rows: 1 }]);

    controller.capture(7);
    expect(controller.snapshot.capturedPointerIds).toEqual([7]);
    controller.focus(false);
    expect(controller.snapshot.capturedPointerIds).toEqual([]);
    expect(() => controller.input("late")).toThrow(/focus/u);
    expect(controller.focus(true).focused).toBe(true);
    expect(controller.unmount().state).toBe("closed");
    expect(controller.snapshot).toMatchObject({
      frame: null,
      surface: undefined,
      scrollback: [],
      focused: false,
      capturedPointerIds: [],
    });
    expect(cleanups).toBe(1);
    expect(() => controller.input("late")).toThrow(/closed/u);
  });

  it("fails closed for input and resize without authoritative child callbacks", () => {
    const controller = new TerminalSurfaceController({ frame: frame(), focused: true });
    expect(controller.snapshot).toMatchObject({ inputSupported: false, resizeSupported: false });
    expect(() => controller.input("x")).toThrow(/unsupported/u);
    expect(() => controller.resize(4, 2)).toThrow(/unsupported/u);
  });

  it("releases every pointer capture on route changes and enforces the capture bound", () => {
    const controller = new TerminalSurfaceController({ frame: frame(), focused: true });
    for (let pointer = 1; pointer <= MAX_TERMINAL_SURFACE_POINTER_CAPTURES; pointer += 1) {
      controller.capture(pointer);
    }
    expect(() => controller.capture(MAX_TERMINAL_SURFACE_POINTER_CAPTURES + 1)).toThrow(/limit/u);
    controller.cancelCapture(1);
    controller.capture(MAX_TERMINAL_SURFACE_POINTER_CAPTURES + 1);
    controller.focus(false);
    expect(controller.snapshot.capturedPointerIds).toEqual([]);
  });
});
