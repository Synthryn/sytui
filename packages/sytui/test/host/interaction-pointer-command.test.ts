import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  MAX_INTERACTION_DEPTH,
  type CommandInvocation,
} from "../../src/core/interaction-shared.ts";
import {
  InputInteractionHost,
  type InputInteractionAsyncCommandHandler,
  type InputInteractionCommandHandler,
  type InputMouseEvent,
} from "../../src/host/index.ts";
import {
  createCommandContext,
  dispatchPointerCommand,
  hasPointerCommandRoute,
} from "../../src/host/interaction-dispatch-support.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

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
  focusScopeId?: string | null,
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
      ...(focusScopeId === undefined ? {} : { focusScopeId }),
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
    host: new InputInteractionHost(
      omitUndefined({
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
    ),
    invocations,
  };
}

const pointerMetadata = Object.freeze({
  phase: "release" as const,
  column: 0,
  row: 0,
  deltaColumn: 0,
  deltaRow: 0,
  modifiers: Object.freeze([]),
});

describe("SyTUI parent-owned pointer command routing", () => {
  it.each([
    ["matching", "main", { commandId: "child.activate" }, 1],
    ["mismatched", "other", null, 0],
    ["none", null, null, 0],
  ] as const)(
    "%s focus scope controls pointer command dispatch",
    (_label, focusScopeId, expectedCommand, expectedInvocations) => {
      const fixture = parentOwnerFixture("activate", undefined, undefined, focusScopeId);

      expect(fixture.host.dispatch(mouse("press", 3))).toMatchObject({ ok: true });
      const result = fixture.host.dispatch(mouse("release", 3));
      expect(result).toMatchObject({
        ok: true,
        value: {
          handled: true,
        },
      });
      expect(result).toMatchObject({ value: { command: expectedCommand } });
      expect(fixture.invocations).toHaveLength(expectedInvocations);
    },
  );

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

  it("does not route a modal descendant through a background ancestor", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(
      dispatcher.replaceTargets([
        {
          nodeId: 1n,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
        {
          nodeId: 10n,
          parentId: 1n,
          layer: "modal",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
        {
          nodeId: 11n,
          parentId: 10n,
          layer: "modal",
          visible: true,
          pointerEvents: "auto",
          focusable: false,
          disabled: false,
        },
      ]),
    ).toMatchObject({ ok: true });
    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n] },
        { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
      ]),
    ).toMatchObject({ ok: true });
    expect(focus.pushModal("dialog")).toMatchObject({ ok: true });
    expect(
      commands.register({
        id: "background.activate",
        title: "background activate",
        source: "application",
        targetId: 1n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });
    const context = createCommandContext(focus, "pointer");
    expect(context).toMatchObject({ focusScopeId: "dialog", modalScopeId: "dialog" });

    expect(
      hasPointerCommandRoute(commands, dispatcher, focus, "activate", "primary", 11n, 10n, context),
    ).toBe(false);
    expect(
      dispatchPointerCommand(
        commands,
        dispatcher,
        focus,
        "activate",
        "primary",
        11n,
        10n,
        pointerMetadata,
      ),
    ).toEqual({ ok: true, value: null });

    const hitTester = new HitTester();
    expect(
      hitTester.replace([
        {
          targetId: 11n,
          ownerId: 10n,
          rect: { column: 0, row: 0, width: 2, height: 2 },
          layer: "modal",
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
    expect(host.dispatch(mouse("press", 0, 0))).toMatchObject({
      ok: true,
      value: { targetId: 11n, command: null },
    });
    expect(host.dispatch(mouse("release", 0, 0))).toMatchObject({
      ok: true,
      value: { targetId: 11n, handled: true, command: null },
    });
    expect(invocations).toEqual([]);
  });

  it.each([
    ["disabled", { disabled: true }],
    ["pointer-disabled", { pointerEvents: "none" as const }],
    ["invisible", { visible: false }],
  ] as const)("rejects a %s ancestor candidate", (_state, change) => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(
      dispatcher.replaceTargets([
        {
          nodeId: 1n,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
        {
          nodeId: 2n,
          parentId: 1n,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: false,
          disabled: false,
          ...change,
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
      ]),
    ).toMatchObject({ ok: true });
    expect(focus.registerScope({ id: "main", nodeIds: [1n] })).toMatchObject({ ok: true });
    expect(
      commands.register({
        id: "ancestor.activate",
        title: "ancestor activate",
        source: "ancestor",
        targetId: 2n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });
    const context = createCommandContext(focus, "pointer");

    expect(
      hasPointerCommandRoute(commands, dispatcher, focus, "activate", "primary", 3n, 2n, context),
    ).toBe(false);
    expect(
      dispatchPointerCommand(
        commands,
        dispatcher,
        focus,
        "activate",
        "primary",
        3n,
        2n,
        pointerMetadata,
      ),
    ).toEqual({ ok: true, value: null });
  });

  it("fails closed for a repeated parent cycle during probe and dispatch", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(
      dispatcher.registerTarget({
        nodeId: 1n,
        parentId: 2n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      }),
    ).toMatchObject({ ok: true });
    expect(
      dispatcher.registerTarget({
        nodeId: 2n,
        parentId: 1n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: false,
        disabled: false,
      }),
    ).toMatchObject({ ok: true });
    expect(focus.registerScope({ id: "main", nodeIds: [1n] })).toMatchObject({ ok: true });
    expect(
      commands.register({
        id: "cycle.activate",
        title: "cycle activate",
        source: "ancestor",
        targetId: 1n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });
    const context = createCommandContext(focus, "pointer");

    expect(
      hasPointerCommandRoute(commands, dispatcher, focus, "activate", "primary", 1n, 2n, context),
    ).toBe(false);
    expect(
      dispatchPointerCommand(
        commands,
        dispatcher,
        focus,
        "activate",
        "primary",
        1n,
        2n,
        pointerMetadata,
      ),
    ).toMatchObject({
      ok: false,
      error: {
        code: "interaction-limit-exceeded",
        operation: "interaction.pointer.command",
      },
    });
  });

  it("bounds an over-depth parent chain during probe and dispatch", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    let parentId: bigint | null = null;
    for (let nodeId = 1n; nodeId <= BigInt(MAX_INTERACTION_DEPTH + 1); nodeId += 1n) {
      expect(
        dispatcher.registerTarget({
          nodeId,
          parentId,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: parentId === null,
          disabled: false,
        }),
      ).toMatchObject({ ok: true });
      parentId = nodeId;
    }
    expect(focus.registerScope({ id: "main", nodeIds: [1n] })).toMatchObject({ ok: true });
    expect(
      commands.register({
        id: "deep.activate",
        title: "deep activate",
        source: "ancestor",
        targetId: 1n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });
    const context = createCommandContext(focus, "pointer");
    const targetId = BigInt(MAX_INTERACTION_DEPTH + 1);

    expect(
      hasPointerCommandRoute(
        commands,
        dispatcher,
        focus,
        "activate",
        "primary",
        targetId,
        null,
        context,
      ),
    ).toBe(false);
    expect(
      dispatchPointerCommand(
        commands,
        dispatcher,
        focus,
        "activate",
        "primary",
        targetId,
        null,
        pointerMetadata,
      ),
    ).toMatchObject({
      ok: false,
      error: {
        code: "interaction-limit-exceeded",
        operation: "interaction.pointer.command",
      },
    });
  });
});
