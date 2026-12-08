import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher, type InteractionTarget } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { InputInteractionHost, type InputMouseEvent } from "../../src/host/index.ts";

const target = (nodeId: bigint, overrides: Partial<InteractionTarget> = {}): InteractionTarget => ({
  nodeId,
  parentId: null,
  layer: "content",
  visible: true,
  pointerEvents: "auto",
  focusable: true,
  disabled: false,
  ...overrides,
});

function mouse(action: "press" | "release"): InputMouseEvent {
  return {
    type: "mouse",
    action,
    button: action === "press" ? "primary" : "none",
    column: 1,
    row: 1,
    delta: 0,
    modifiers: [],
    routeGeneration: "0",
  };
}

/** Button 1 under the pointer, an unrelated field 2, and a dialog 10 that is not open yet. */
function fixture() {
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  for (const node of [target(1n), target(2n), target(10n, { layer: "modal" })]) {
    expect(dispatcher.registerTarget(node)).toMatchObject({ ok: true });
  }
  expect(
    focus.replaceScopes([
      { id: "root", nodeIds: [1n, 2n] },
      { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
    ]),
  ).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher,
    focus,
    hitTester,
  });
  return { dispatcher, focus, host };
}

describe("a focus request during a press", () => {
  it("still activates the pressed target on release", () => {
    const { focus, host } = fixture();
    expect(host.dispatch(mouse("press"))).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(host.requestFocus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(host.dispatch(mouse("release"))).toMatchObject({
      ok: true,
      value: { pointer: { targetId: 1n, activated: true, cancelled: false } },
    });
  });

  it("cancels the press when its target was removed", () => {
    const { dispatcher, host } = fixture();
    expect(host.dispatch(mouse("press"))).toMatchObject({ ok: true });
    expect(dispatcher.unregisterTarget(1n)).toMatchObject({ ok: true });
    expect(host.requestFocus(2n)).toEqual({ ok: true, value: 2n });
    expect(host.dispatch(mouse("release"))).toMatchObject({
      ok: true,
      value: { pointer: { activated: false } },
    });
  });

  it("cancels the press when a modal opened over its target", () => {
    const { focus, host } = fixture();
    expect(host.dispatch(mouse("press"))).toMatchObject({ ok: true });
    expect(focus.pushModal("dialog")).toMatchObject({ ok: true });
    expect(host.requestFocus(10n)).toEqual({ ok: true, value: 10n });
    expect(host.dispatch(mouse("release"))).toMatchObject({
      ok: true,
      value: { pointer: { activated: false } },
    });
  });
});

describe("a press with no preceding motion (a touch tap)", () => {
  const at = (action: "press" | "release" | "move"): InputMouseEvent => ({
    ...mouse(action === "move" ? "release" : action),
    action,
    button: action === "press" ? "primary" : "none",
  });

  it("focuses and activates the target under it", () => {
    const { focus, host } = fixture();
    expect(host.dispatch(at("press"))).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(host.dispatch(at("release"))).toMatchObject({
      ok: true,
      value: { pointer: { targetId: 1n, activated: true } },
    });
  });

  it("does the same when the motion arrives in the same chunk", () => {
    const { focus, host } = fixture();
    const results = host.dispatchBatch([at("move"), at("press"), at("release")]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(results[2]).toMatchObject({
      value: { pointer: { targetId: 1n, activated: true } },
    });
  });
});
