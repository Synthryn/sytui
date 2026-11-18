import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  TerminalInputDecoder,
  type InputInteractionCommandHandler,
  type InputMouseEvent,
} from "../../src/host/index.ts";

function wheel(column: number, row: number, delta: -1 | 1 = 1): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action: "wheel",
    button: "none",
    column,
    row,
    delta,
    modifiers: Object.freeze([]),
    routeGeneration: "0",
  });
}

function target(nodeId: bigint, parentId: bigint | null, layer: "content" | "popover" = "content") {
  return {
    nodeId,
    parentId,
    layer,
    visible: true,
    pointerEvents: "auto" as const,
    focusable: true,
    disabled: false,
  };
}

function overlayRegion(pointerEvents: "auto" | "none" = "auto", disabled = false) {
  return {
    targetId: 2n,
    ownerId: 2n,
    rect: { column: 1, row: 1, width: 4, height: 3 },
    layer: "popover" as const,
    paintOrder: 1,
    visible: true,
    pointerEvents,
    disabled,
  };
}

function toCell(value: { column: number; row: number }) {
  return { column: Math.floor(value.column / 8), row: Math.floor(value.row / 16) };
}

function nestedFixture(canScrollChild: () => boolean) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  for (const value of [target(1n, null), target(2n, 1n), target(3n, 2n)]) {
    expect(dispatcher.registerTarget(value)).toMatchObject({ ok: true });
  }
  expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n, 3n] })).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 3n,
        ownerId: 2n,
        rect: { column: 1, row: 1, width: 4, height: 3 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "child.scroll",
      title: "scroll child",
      source: "focused-component",
      targetId: 2n,
      contextPredicate: canScrollChild,
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "parent.scroll",
      title: "scroll parent",
      source: "focused-component",
      targetId: 1n,
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
  ).toMatchObject({ ok: true });
  const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: (invocation) => {
      invocations.push(invocation);
    },
  });
  return { dispatcher, focus, hitTester, host, invocations };
}

describe("wheel target conformance", () => {
  it("keeps SGR and legacy X10 wheel directions aligned", () => {
    const parser = new TerminalInputDecoder();
    const sgr = parser.feed("\x1b[<64;2;2M\x1b[<65;2;2M", { atMs: 1 });
    expect(sgr).toMatchObject([
      { type: "mouse", action: "wheel", button: "none", delta: -1 },
      { type: "mouse", action: "wheel", button: "none", delta: 1 },
    ]);

    const x10 = parser.feed(
      Uint8Array.from([0x1b, 0x5b, 0x4d, 96, 33, 33, 0x1b, 0x5b, 0x4d, 97, 33, 33]),
      { atMs: 2 },
    );
    expect(x10).toMatchObject([
      { type: "mouse", action: "wheel", button: "none", delta: -1 },
      { type: "mouse", action: "wheel", button: "none", delta: 1 },
    ]);
  });

  it("uses the nearest scroll target and falls back to its parent at a boundary", () => {
    let canScrollChild = true;
    const fixture = nestedFixture(() => canScrollChild);

    expect(fixture.host.dispatch(wheel(2, 2))).toMatchObject({
      ok: true,
      value: { command: { commandId: "child.scroll", targetId: 2n } },
    });
    canScrollChild = false;
    expect(fixture.host.dispatch(wheel(2, 2))).toMatchObject({
      ok: true,
      value: { command: { commandId: "parent.scroll", targetId: 1n } },
    });
    expect(fixture.invocations.map(({ commandId }) => commandId)).toEqual([
      "child.scroll",
      "parent.scroll",
    ]);
  });

  it("prefers an eligible overlay and ignores disabled or transparent overlays", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    for (const value of [target(1n, null), target(2n, null, "popover")]) {
      expect(dispatcher.registerTarget(value)).toMatchObject({ ok: true });
    }
    expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n] })).toMatchObject({ ok: true });
    for (const [commandId, targetId] of [
      ["content.scroll", 1n],
      ["overlay.scroll", 2n],
    ] as const) {
      expect(
        commands.register({
          id: commandId,
          title: commandId,
          source: "focused-component",
          targetId,
          pointerRoutes: [{ gesture: "scroll", button: null }],
        }),
      ).toMatchObject({ ok: true });
    }
    expect(
      hitTester.replace([
        {
          targetId: 1n,
          ownerId: 1n,
          rect: { column: 1, row: 1, width: 4, height: 3 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
        overlayRegion(),
      ]),
    ).toMatchObject({ ok: true });
    const invocations: string[] = [];
    const host = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        invocations.push(invocation.commandId);
      },
    });

    expect(host.dispatch(wheel(2, 2))).toMatchObject({
      ok: true,
      value: { command: { commandId: "overlay.scroll" } },
    });
    expect(
      hitTester.replace([
        overlayRegion("auto", true),
        {
          targetId: 1n,
          ownerId: 1n,
          rect: { column: 1, row: 1, width: 4, height: 3 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toMatchObject({ ok: true });
    expect(host.dispatch(wheel(2, 2))).toMatchObject({
      ok: true,
      value: { command: { commandId: "content.scroll" } },
    });
    expect(
      hitTester.replace([
        overlayRegion("none"),
        {
          targetId: 1n,
          ownerId: 1n,
          rect: { column: 1, row: 1, width: 4, height: 3 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toMatchObject({ ok: true });
    expect(host.dispatch(wheel(2, 2))).toMatchObject({
      ok: true,
      value: { command: { commandId: "content.scroll" } },
    });
    expect(invocations).toEqual(["overlay.scroll", "content.scroll", "content.scroll"]);
  });

  it("keeps cell hit targets stable across measured pixel conversion and resize fallback", () => {
    const fixture = nestedFixture(() => true);
    const cell = { column: 2, row: 2 };
    const pixel = { column: cell.column * 8 + 4, row: cell.row * 16 + 8 };
    expect(fixture.host.dispatch(wheel(cell.column, cell.row))).toMatchObject({
      ok: true,
      value: { targetId: 3n },
    });
    expect(fixture.host.dispatch(wheel(toCell(pixel).column, toCell(pixel).row))).toMatchObject({
      ok: true,
      value: { targetId: 3n },
    });
    expect(
      fixture.host.dispatch({ type: "resize", columns: 12, rows: 8, routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { route: "resize", viewport: { columns: 12, rows: 8 } } });
    expect(fixture.host.dispatch(wheel(cell.column, cell.row))).toMatchObject({
      ok: true,
      value: { targetId: 3n },
    });
  });
});
