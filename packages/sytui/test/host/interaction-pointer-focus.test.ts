import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { InputInteractionHost, type InputMouseEvent } from "../../src/host/index.ts";

function mouse(action: InputMouseEvent["action"], column: number, row: number): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action,
    button: action === "release" ? "none" : "primary",
    column,
    row,
    delta: 0,
    modifiers: Object.freeze([]),
    routeGeneration: "0",
  });
}

function fixture(): Readonly<{
  readonly focus: FocusManager;
  readonly host: InputInteractionHost;
}> {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  for (const nodeId of [2n, 3n]) {
    expect(
      dispatcher.registerTarget({
        nodeId,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      }),
    ).toMatchObject({ ok: true });
  }
  expect(focus.registerScope({ id: "main", nodeIds: [2n, 3n] })).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 3n,
        ownerId: 3n,
        rect: { column: 8, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  return Object.freeze({
    focus,
    host: new InputInteractionHost({ commands, dispatcher, focus, hitTester }),
  });
}

describe("SyTUI pointer focus transaction", () => {
  it("focuses the nearest enabled ancestor for a nested pointer target", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    expect(
      dispatcher.replaceTargets([
        {
          nodeId: 2n,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
        {
          nodeId: 3n,
          parentId: 2n,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: false,
          disabled: false,
        },
        {
          nodeId: 4n,
          parentId: 3n,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: false,
          disabled: false,
        },
      ]),
    ).toMatchObject({ ok: true });
    expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toMatchObject({ ok: true });
    expect(
      hitTester.replace([
        {
          targetId: 4n,
          ownerId: 3n,
          rect: { column: 2, row: 1, width: 4, height: 2 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toMatchObject({ ok: true });
    const host = new InputInteractionHost({ commands, dispatcher, focus, hitTester });

    expect(host.dispatch(mouse("press", 3, 1))).toMatchObject({
      ok: true,
      value: { targetId: 4n },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(host.dispatch(mouse("release", 3, 1))).toMatchObject({
      ok: true,
      value: { targetId: 4n, pointer: { activated: true } },
    });
  });

  it("starts a new press when the old release was lost when the release was lost and a new press arrives", () => {
    const { focus, host } = fixture();

    expect(host.dispatch(mouse("press", 3, 1))).toMatchObject({ ok: true, value: { targetId: 2n } });
    expect(host.dispatch(mouse("press", 9, 1))).toMatchObject({ ok: true, value: { targetId: 3n } });
    expect(focus.state.focusedNodeId).toBe(3n);

    expect(host.dispatch(mouse("release", 9, 1))).toMatchObject({
      ok: true,
      value: { targetId: 3n, pointer: { activated: )).toMatchObject({
      ok: true,
      value: { targetId: 3n, pointer: { activated: true } },
    });
  });
});
