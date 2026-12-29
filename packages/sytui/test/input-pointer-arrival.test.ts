import { describe, expect, it } from "vitest";
import { handleInputPointer } from "../src/input-pointer.ts";
import type { SytuiInputMouseEvent } from "../src/public-types.ts";

describe("custom binding double click", () => {
  const click = (gapMs: number) => {
    const selections: unknown[] = [];
    const controller = {
      snapshot: { focused: true, value: "hello world", cursor: 0 },
      setSelection: (start: number, end: number) => {
        selections.push([start, end]);
        return { ok: true };
      },
    };
    const binding = { nodeId: 1n, controller } as never;
    const rect = { column: 0, row: 0, width: 20, height: 1 };
    const artifacts = { hitRegions: [{ ownerId: 1n, targetId: 1n, visible: true, rect }] } as never;
    const states = new WeakMap();
    for (const [action, arrivedAtMs] of [
      ["press", 0],
      ["release", 0],
      ["press", gapMs],
    ] as const) {
      const event = { type: "mouse", action, button: "primary", column: 0, row: 0, modifiers: [] };
      handleInputPointer(
        binding,
        { ...event, arrivedAtMs } as unknown as SytuiInputMouseEvent,
        artifacts,
        states,
      );
    }
    return JSON.stringify(selections.at(-1));
  };

  it("counts by arrival time, not handling time", () => {
    expect(click(100)).not.toEqual(click(10_000));
  });
});
