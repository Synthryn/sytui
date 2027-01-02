import { describe, expect, it, vi } from "vitest";

import { normalizeFrame } from "../../src/controllers/text-selection-frame.ts";
import { selectionRow } from "../../src/controllers/text-selection-geometry.ts";
import {
  TextSelectionController,
  type TextSelectionFrame,
} from "../../src/controllers/text-selection.ts";
import { MAX_CONTROLLER_LISTENERS } from "../../src/controllers/shared.ts";

const noopSelectionListener = (): void => undefined;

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

  it("starts nothing on a press outside the frame and keeps a drag that leaves it", () => {
    for (const outside of [
      { column: 1, row: 65_535 },
      { column: 65_535, row: 0 },
    ]) {
      const controller = new TextSelectionController({ frame });
      const press = { action: "press", button: "primary", ...outside } as const;
      expect(controller.dispatchPointer(press).handled).toBe(false);
      controller.pointer({ action: "move", button: "primary", column: 1, row: 1 });
      expect(controller.snapshot).toMatchObject({ selection: null, dragging: false });

      controller.pointer({ action: "press", button: "primary", column: 1, row: 0 });
      controller.pointer({ action: "move", button: "primary", ...outside });
      controller.pointer({ action: "release", button: "primary", ...outside });
      expect(controller.snapshot.dragging).toBe(false);
      expect(controller.copy()).not.toBe("");
    }
  });

  it("forgets a click once the double-click time has passed", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    const controller = new TextSelectionController({ frame });
    const click = (): void => {
      controller.pointer({ action: "press", button: "primary", column: 0, row: 0 });
      controller.pointer({ action: "release", button: "primary", column: 0, row: 0 });
    };

    click();
    now.mockReturnValue(5000);
    click();
    expect(controller.snapshot.granularity).toBe("cell");
    now.mockReturnValue(5100);
    click();
    expect(controller.snapshot.granularity).toBe("word");
    now.mockRestore();
  });

  it("counts clicks by when they arrived, not by when the app got to them", () => {
    const controller = new TextSelectionController({ frame });
    const press = (arrivedAtMs: number): void => {
      controller.pointer({ action: "press", button: "primary", column: 0, row: 0, arrivedAtMs });
    };

    press(1000);
    press(9000);
    expect(controller.snapshot.granularity).toBe("cell");
    press(9100);
    expect(controller.snapshot.granularity).toBe("word");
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

  it("keeps committed state when a listener throws and removes the faulty listener", () => {
    const controller = new TextSelectionController({ frame });
    let failedNotifications = 0;
    const healthyNotifications: bigint[] = [];
    controller.subscribe(() => {
      failedNotifications += 1;
      throw new Error("broken selection subscriber");
    });
    controller.subscribe((snapshot) => healthyNotifications.push(snapshot.revision));

    expect(controller.select({ column: 0, row: 0 })).toMatchObject({
      revision: 1n,
      selection: { anchor: { column: 0, row: 0 }, extent: { column: 0, row: 0 } },
    });
    expect(controller.listenerFailure).toMatchObject({
      code: "controller-listener-failed",
      operation: "text-selection.notify",
      received: ["Error:27"],
    });
    expect(controller.select({ column: 1, row: 0 }).revision).toBe(2n);
    expect(failedNotifications).toBe(1);
    expect(healthyNotifications).toEqual([1n, 2n]);
  });

  it("rejects subscriptions above the shared controller listener cap", () => {
    const controller = new TextSelectionController();
    const unsubscribers = Array.from({ length: MAX_CONTROLLER_LISTENERS }, () =>
      controller.subscribe(noopSelectionListener),
    );

    expect(() => controller.subscribe(noopSelectionListener)).toThrow(
      `at most ${MAX_CONTROLLER_LISTENERS} listeners are supported`,
    );
    for (const unsubscribe of unsubscribers) unsubscribe();
  });

  it("disposes listeners idempotently and ignores later mutations", () => {
    const controller = new TextSelectionController({ frame });
    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });

    expect(controller.dispose()).toEqual({ ok: true, value: null });
    expect(controller.dispose()).toEqual({ ok: true, value: null });
    expect(controller.disposed).toBe(true);
    expect(controller.subscribe(() => undefined)).toBeTypeOf("function");
    expect(controller.select({ column: 0, row: 0 })).toMatchObject({ revision: 0n });
    expect(notifications).toBe(0);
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

  it("selects a span whole when the engine gave it a width this runtime measures differently", () => {
    // The runtime counts this as one cell; the engine laid it out in two.
    const disputed: TextSelectionFrame = {
      unicodeProfile: "sytui-unicode-17-narrow-v1",
      columns: 4,
      rows: 1,
      spans: [
        { row: 0, column: 0, width: 2, text: "e\u0301" },
        { row: 0, column: 2, width: 2, text: "ab" },
      ],
    };
    expect(normalizeFrame(disputed)?.spans).toHaveLength(2);
    const row = selectionRow(disputed, 0);

    expect(row.units.map(({ unit }) => [unit.column, unit.width, unit.text])).toEqual([
      [0, 2, "e\u0301"],
      [2, 1, "a"],
      [3, 1, "b"],
    ]);
  });

  it("normalizes cell tables to the same frozen values and shares empty cells", () => {
    const normalized = normalizeFrame({
      unicodeProfile: "sytui-unicode-17-narrow-v1",
      columns: 4,
      rows: 2,
      spans: [
        { id: "a", row: 0, column: 0, width: 1, text: "a", selectable: true, selected: true },
        { id: "w", row: 0, column: 1, width: 2, text: "界", selectable: false },
      ],
      cells: [
        { kind: "head", spanId: "a", headOffset: null, selectable: true, selected: true },
        { kind: "head", spanId: "w", headOffset: null },
        { kind: "continuation", spanId: "w", headOffset: 1 },
        { kind: "empty", spanId: null, headOffset: null },
        ...Array.from({ length: 4 }, () => ({
          kind: "empty" as const,
          spanId: null,
          headOffset: null,
          selectable: false,
        })),
      ],
    });
    const empty = {
      kind: "empty",
      spanId: null,
      headOffset: null,
      selectable: false,
      selected: false,
      rendererSelected: false,
    };
    expect(normalized?.cells).toEqual([
      {
        kind: "head",
        spanId: "a",
        headOffset: null,
        selectable: true,
        selected: true,
        rendererSelected: false,
      },
      { ...empty, kind: "head", spanId: "w" },
      { ...empty, kind: "continuation", spanId: "w", headOffset: 1 },
      empty,
      empty,
      empty,
      empty,
      empty,
    ]);
    expect(Object.isFrozen(normalized?.cells)).toBe(true);
    expect(normalized?.cells?.every((cell) => Object.isFrozen(cell))).toBe(true);
    expect(normalized?.cells?.[3]).toBe(normalized?.cells?.[7]);
  });
});

describe("TextSelectionController frame source", () => {
  it("defers an idle frame until it is read and keeps a captured snapshot stable", () => {
    const controller = new TextSelectionController();
    let reads = 0;
    const snapshot = controller.setFrameSource(() => {
      reads += 1;
      return frame;
    });
    expect(reads).toBe(0);
    expect(snapshot.hasSelection).toBe(false);

    expect(controller.frame?.columns).toBe(6);
    expect(snapshot.frame?.columns).toBe(6);
    expect(reads).toBe(1);
  });

  it("answers a wheel report without reading the frame", () => {
    const controller = new TextSelectionController();
    let reads = 0;
    controller.setFrameSource(() => {
      reads += 1;
      return frame;
    });

    const dispatch = controller.dispatchPointer({ action: "wheel", column: 0, row: 0 });

    expect(dispatch).toMatchObject({ handled: false, changed: false });
    expect(reads).toBe(0);
  });

  it("materializes the frame at once while a selection must be re-validated", () => {
    const controller = new TextSelectionController({ frame });
    controller.pointer({ action: "press", button: "primary", column: 0, row: 0 });
    controller.pointer({ action: "release", button: "primary", column: 0, row: 0 });
    let reads = 0;
    controller.setFrameSource(() => {
      reads += 1;
      return frame;
    });
    expect(reads).toBe(1);
  });
});
