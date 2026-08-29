import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CommandInvocation,
} from "@sytui/core";
import {
  InputInteractionHost,
  type InputInteractionAsyncCommandHandler,
  type InputInteractionCommandHandler,
  type InputMouseEvent,
} from "../src/index.ts";

function mouse(action: InputMouseEvent["action"], column: number, row = 1): InputMouseEvent {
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

interface ParentOwnerFixture {
  readonly commands: CommandRegistry;
  readonly host: InputInteractionHost;
  readonly invocations: CommandInvocation[];
}

function parentOwnerFixture(
  route: "activate" | "drag",
  onCommand?: InputInteractionCommandHandler,
  onCommandAsync?: InputInteractionAsyncCommandHandler,
): ParentOwnerFixture {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  expect(
    dispatcher.registerTarget({
      nodeId: 2n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }),
  ).toMatchObject({ ok: true });
  expect(
    dispatcher.registerTarget({
      nodeId: 3n,
      parentId: 2n,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: false,
      disabled: false,
    }),
  ).toMatchObject({ ok: true });
  expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: `child.${route}`,
      title: `child ${route}`,
      source: "focused-component",
      targetId: 3n,
      pointerRoutes: [{ gesture: route, button: "primary" }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 3n,
        ownerId: 2n,
        rect: { column: 2, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  const invocations: CommandInvocation[] = [];
  return {
    commands,
    host: new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand:
        onCommand ??
        ((invocation) => {
          invocations.push(invocation);
        }),
      onCommandAsync,
    }),
    invocations,
  };
}

describe("SyTUI parent-owned pointer command routing", () => {
  it("dispatches an activation route against the hit target, not its owner", () => {
    const fixture = parentOwnerFixture("activate");

    expect(fixture.host.dispatch(mouse("press", 3))).toMatchObject({
      ok: true,
      value: { targetId: 3n, pointer: { targetId: 3n, ownerId: 2n }, command: null },
    });
    expect(fixture.host.dispatch(mouse("release", 3))).toMatchObject({
      ok: true,
      value: {
        targetId: 3n,
        handled: true,
        command: { commandId: "child.activate", targetId: 3n, gesture: "activate" },
        pointer: { targetId: 3n, ownerId: 2n, activated: true },
      },
    });
    expect(fixture.invocations.map((invocation) => invocation.targetId)).toEqual([3n]);
  });

  it("uses the child target for async activation routes with a parent owner", async () => {
    const calls: CommandInvocation[] = [];
    const fixture = parentOwnerFixture("activate", undefined, async (invocation) => {
      calls.push(invocation);
      await Promise.resolve();
    });

    expect(await fixture.host.dispatchAsync(mouse("press", 3))).toMatchObject({
      ok: true,
      value: { targetId: 3n, command: null },
    });
    expect(await fixture.host.dispatchAsync(mouse("release", 3))).toMatchObject({
      ok: true,
      value: {
        targetId: 3n,
        handled: true,
        command: { commandId: "child.activate", targetId: 3n },
      },
    });
    expect(calls.map((invocation) => invocation.targetId)).toEqual([3n]);
  });

  it("captures and cancels a child drag route without changing its parent owner", () => {
    const fixture = parentOwnerFixture("drag");

    expect(fixture.host.dispatch(mouse("press", 3))).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "child.drag", targetId: 3n, gesture: "drag" },
        pointer: { targetId: 3n, ownerId: 2n, captured: false },
      },
    });
    expect(fixture.host.dispatch(mouse("move", 20, 8))).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "child.drag", targetId: 3n, gesture: "drag" },
        pointer: { targetId: 3n, ownerId: 2n, captured: true },
      },
    });
    expect(fixture.host.cancelPointer()).toMatchObject({
      ok: true,
      value: { targetId: 3n, ownerId: 2n, cancelled: true },
    });
    expect(fixture.invocations.map((invocation) => invocation.targetId)).toEqual([3n, 3n, 3n]);
    expect(fixture.invocations.map((invocation) => invocation.pointer?.phase)).toEqual([
      "press",
      "move",
      "cancel",
    ]);
  });

  it("walks retained ancestors when the hit owner is an intermediate node", () => {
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
      commands.register({
        id: "ancestor.activate",
        title: "ancestor activate",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });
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
    const invocations: CommandInvocation[] = [];
    const host = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });

    expect(host.dispatch(mouse("press", 3))).toMatchObject({
      ok: true,
      value: { targetId: 4n, pointer: { targetId: 4n, ownerId: 3n } },
    });
    expect(host.dispatch(mouse("release", 3))).toMatchObject({
      ok: true,
      value: {
        targetId: 4n,
        handled: true,
        command: { commandId: "ancestor.activate", targetId: 2n, gesture: "activate" },
      },
    });
    expect(invocations.map((invocation) => invocation.targetId)).toEqual([2n]);
  });
});
