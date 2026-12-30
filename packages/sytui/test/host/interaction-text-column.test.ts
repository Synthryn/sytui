import { describe, expect, it } from "vitest";
import type { SyntheticInteractionEvent } from "../../src/core/interaction-events.ts";
import type { InputMouseEvent } from "../../src/host/input-types.ts";
import { hostFixture, mouseWheel, recordWheelDelta } from "./interaction-host-support.ts";

/** Reported at column 20, over text that stands at column 3, inside the fixture's button. */
const TURNED = { column: 20, textColumn: 3, row: 2 };

function mouse(action: InputMouseEvent["action"], at: Partial<InputMouseEvent>): InputMouseEvent {
  return {
    type: "mouse",
    action,
    button: action === "release" ? "none" : "primary",
    column: 0,
    row: 0,
    delta: 0,
    modifiers: [],
    routeGeneration: "0",
    ...at,
  };
}

function dragFixture() {
  const fixture = hostFixture();
  const registered = fixture.commands.register({
    id: "canvas.drag",
    title: "drag canvas",
    source: "focused-component",
    targetId: 2n,
    pointerRoutes: [{ gesture: "drag", button: "primary" }],
  });
  expect(registered.ok).toBe(true);
  return fixture;
}

function recordColumn(columns: number[], event: SyntheticInteractionEvent): void {
  if (event.input.kind === "pointer") columns.push(event.input.column);
}

describe("which element a pointer on turned text is over", () => {
  it("presses it and tells its listener the pointer's own column", () => {
    const { dispatcher, host } = hostFixture();
    const columns: number[] = [];
    dispatcher.addListener(2n, "target", (event) => recordColumn(columns, event));
    expect(host.dispatch(mouse("press", TURNED))).toMatchObject({
      ok: true,
      value: { targetId: 2n },
    });
    expect(columns).toEqual([20]);
  });

  it("hovers it", () => {
    const { host } = hostFixture();
    expect(host.dispatch(mouse("move", { ...TURNED, button: "none" }))).toMatchObject({
      ok: true,
      value: { targetId: 2n },
    });
  });

  it("scrolls it, and joins the wheel steps over it", () => {
    const { dispatcher, host } = hostFixture();
    const deltas: number[] = [];
    dispatcher.addListener(2n, "target", (event) => recordWheelDelta(deltas, event));
    const step = { ...mouseWheel(1), ...TURNED };
    host.dispatchBatch([step, step, step]);
    expect(deltas).toEqual([3]);
  });

  it("starts no capture while a drag stays on it", () => {
    const { host } = dragFixture();
    host.dispatch(mouse("press", TURNED));
    expect(host.dispatch(mouse("move", { ...TURNED, column: 21, textColumn: 2 }))).toMatchObject({
      ok: true,
      value: { pointer: { targetId: 2n, captured: false } },
    });
    expect(host.dispatch(mouse("move", { column: 3, textColumn: 20, row: 2 }))).toMatchObject({
      ok: true,
      value: { pointer: { targetId: 2n, captured: true } },
    });
  });
});
