import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createPublicSelectionPointerBridge } from "../src/public-interaction-selection.ts";

const HEIGHT = 4;

/** The screen of a scroll area at `offset`, with an empty row below it. */
const frame = (offset: number) => ({
  unicodeProfile: "sytui-unicode-17-narrow-v1" as const,
  columns: 8,
  rows: HEIGHT + 1,
  spans: Array.from({ length: HEIGHT }, (_, row) => ({
    row,
    column: 0,
    width: 1,
    text: String.fromCodePoint(97 + offset + row),
    sourceNode: String(offset + row + 1),
    sourceStart: 0,
    sourceEnd: 1,
  })),
});

const mouse = (action: "press" | "move" | "release", row: number) => ({
  action,
  button: "primary" as const,
  column: 0,
  delta: 0 as const,
  modifiers: [],
  routeGeneration: "1",
  row,
  type: "mouse" as const,
});

describe("a selection let go while its area scrolls", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is painted again where the last scroll put it, and then no timer runs", () => {
    let offset = 0;
    const controller = new TextSelectionController({ active: true });
    const area = () => ({
      node: "area",
      column: 0,
      row: 0,
      width: 8,
      height: HEIGHT,
      offset,
      max: 20,
    });
    controller.setScroller({ at: area, area, scrollBy: () => undefined });
    controller.setFrame(frame(offset));
    const painted: unknown[] = [];
    const { onMouse } = createPublicSelectionPointerBridge(controller, undefined, undefined, () =>
      painted.push(controller.snapshot.selection?.extent.row),
    );
    onMouse(mouse("press", 1));
    onMouse(mouse("move", HEIGHT));
    onMouse(mouse("release", HEIGHT));
    expect(painted.at(-1)).toBe(3);

    offset = 1;
    controller.setFrameSource(() => frame(offset));
    vi.advanceTimersByTime(50);
    expect(painted.at(-1)).toBe(2);
    expect(controller.copy()).toBe("b\nc\nd");
    expect(vi.getTimerCount()).toBe(0);
  });
});
