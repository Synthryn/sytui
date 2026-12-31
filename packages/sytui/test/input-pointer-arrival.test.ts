import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { TextInputController } from "../src/controllers/index.ts";
import {
  handleInputPointer,
  type PointerSelectionState,
  type SytuiInputPointerArtifacts,
} from "../src/input-pointer.ts";
import type { InputEvent } from "../src/host/index.ts";
import { run } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput, waitForInput } from "./public-facade-fixtures.ts";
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

describe("the time of a click", () => {
  it("knows when a click arrived in an app that names no clock", async () => {
    const stdin = new TestInput();
    const events: InputEvent[] = [];
    const handle = run(createElement("text", null, "click"), {
      advanced: {
        ...appOptions(stdin, new TestOutput()).advanced,
        onRead: (receipt) => void events.push(...receipt.events),
      },
    });
    await handle.whenIdle();
    await waitForInput(stdin);
    const before = performance.now();
    stdin.emit("data", Buffer.from("\u001b[<0;1;1M"));
    const after = performance.now();
    await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("mouse"));
    const press = events.find((event) => event.type === "mouse");
    expect(press?.arrivedAtMs).toBeGreaterThanOrEqual(before);
    expect(press?.arrivedAtMs).toBeLessThanOrEqual(after);
    handle.exit();
    await handle.waitUntilExit();
  });
});
