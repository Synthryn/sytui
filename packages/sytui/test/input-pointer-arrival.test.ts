import { describe, expect, it } from "vitest";
import { TextInputController } from "../src/controllers/index.ts";
import {
  handleInputPointer,
  type PointerSelectionState,
  type SytuiInputPointerArtifacts,
} from "../src/input-pointer.ts";
import type { SytuiInputBinding } from "../src/input-binding.ts";

const artifacts: SytuiInputPointerArtifacts = {
  accessibility: { nodes: [] },
  hitRegions: [
    {
      ownerId: 1n,
      targetId: 1n,
      pointerEvents: "auto",
      visible: true,
      rect: { column: 0, row: 0, width: 20, height: 1 },
    },
  ],
};

/** What two presses `gapMs` apart leave selected. */
function click(gapMs: number): string {
  const controller = new TextInputController({ value: "hello world" });
  const binding: SytuiInputBinding = { nodeId: 1n, controller };
  const states = new WeakMap<SytuiInputBinding["controller"], PointerSelectionState>();
  for (const [action, arrivedAtMs] of [
    ["press", 0],
    ["release", 0],
    ["press", gapMs],
  ] as const) {
    const event = {
      type: "mouse",
      routeGeneration: "pointer",
      action,
      button: "primary",
      column: 0,
      row: 0,
      delta: 0,
      modifiers: [],
      arrivedAtMs,
    } as const;
    handleInputPointer(binding, event, artifacts, states);
  }
  const { selectionStart, selectionEnd } = controller.snapshot;
  return `${String(selectionStart)}-${String(selectionEnd)}`;
}

describe("custom binding double click", () => {
  it("counts by arrival time, not handling time", () => {
    expect(click(100)).not.toEqual(click(10_000));
  });
});
