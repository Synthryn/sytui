import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import type { KeyRun } from "../src/direct-event-records.ts";
import { getFocused } from "../src/direct-focus.ts";
import { HarnessItem, HarnessListBox } from "./components/collections-harness.ts";
import { createFixture } from "./direct-events-helpers.ts";

const COUNT = 30;

async function focusedList(onKeyDownCapture?: () => void) {
  const fixture = createFixture();
  const items = Array.from({ length: COUNT }, (_, index) =>
    h(HarnessItem, { id: `item-${index}`, key: index }, `Item ${index}`),
  );
  fixture.render(
    h("view", { onKeyDownCapture }, h(HarnessListBox, { "aria-label": "Items" }, ...items)),
  );
  await fixture.key("Tab");
  const hold = (key: string, count: number): KeyRun => {
    const run = { count, taken: false };
    fixture.events.preRouteRecord(
      {
        sequence: "1",
        routeGeneration: "native-1",
        event: { type: "key", key, modifiers: [], routeGeneration: "native-1" },
        target: null,
      },
      run,
    );
    return run;
  };
  return { hold };
}

describe("a held arrow key in a list", () => {
  it("moves by every stroke that waited, in one move", async () => {
    const { hold } = await focusedList();
    const start = getFocused()?.id;
    expect(hold("arrowdown", 12)).toEqual({ count: 12, taken: true });
    expect([start, getFocused()?.id]).toEqual(["opt-item-0", "opt-item-12"]);
    hold("arrowup", 5);
    expect(getFocused()?.id).toBe("opt-item-7");
  });

  it("lets a handler around the list count every stroke", async () => {
    let strokes = 0;
    const { hold } = await focusedList(() => void (strokes += 1));
    strokes = 0;
    hold("arrowdown", 12);
    expect(strokes).toBe(12);
  });

  it("stops at the last item", async () => {
    const { hold } = await focusedList();
    hold("arrowdown", COUNT * 2);
    expect(getFocused()?.id).toBe(`opt-item-${COUNT - 1}`);
  });
});
