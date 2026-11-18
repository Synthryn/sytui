import { describe, expect, it } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type CommandInvocation } from "../../src/core/interaction-shared.ts";
import { InputInteractionHost, type InputEvent } from "../../src/host/index.ts";
import {
  isPointerTargetAllowed,
  type PointerAuthorizationScopes,
} from "../../src/host/interaction-pointer-authorization.ts";
import {
  escape,
  hostFixture,
  modalMouseFixture,
  nestedModalMouseFixture,
  parse,
  firstEvent,
  mouseClick,
  mouseWheel,
  recordWheelTrace,
  recordWheelDelta,
  receiptEventType,
  accessibilityFixture,
} from "./interaction-host-support.ts";

describe("SyTUI input interaction host", () => {
  it("does not dispatch drag before a press owns the pointer", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host, seen } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      commands.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    const move = firstEvent(parse(`${escape}[<32;6;3M`));
    expect(host.dispatch(move)).toMatchObject({
      ok: true,
      value: {
        route: "pointer",
        handled: true,
        targetId: 2n,
        command: null,
        pointer: { ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("clears drag ownership after release and terminal focus loss", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      commands.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({ ok: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2m`)))).toMatchObject({
      ok: true,
      value: { pointer: { activated: true } },
    });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;6;3M`)))).toMatchObject({
      ok: true,
      value: {
        handled: false,
        targetId: 2n,
        command: null,
        pointer: { ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual(["button.activate"]);

    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({ ok: true });
    expect(host.dispatch({ type: "focus", focused: false, routeGeneration: "0" })).toMatchObject({
      ok: true,
      value: { route: "focus", terminalFocused: false },
    });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;6;3M`)))).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 2n,
        command: null,
        pointer: { ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "button.activate",
      "canvas.drag",
    ]);
  });

  it("clears drag ownership when the input route generation changes", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      commands.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({ ok: true });
    expect(
      host.dispatch({ type: "key", key: "z", modifiers: [], routeGeneration: "next" }),
    ).toMatchObject({ ok: true });
    expect(
      host.dispatch({
        type: "mouse",
        action: "move",
        button: "primary",
        column: 5,
        row: 2,
        delta: 0,
        modifiers: [],
        routeGeneration: "next",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 2n,
        command: null,
        pointer: { ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations.map((invocation) => invocation.pointer?.phase)).toEqual(["cancel"]);
  });

  it("coalesces equivalent wheel runs without reordering keyboard input", async () => {
    const { dispatcher, focus, host } = hostFixture();
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const trace: string[] = [];
    expect(
      dispatcher.addListener(2n, "target", (event) => recordWheelTrace(trace, event)),
    ).toMatchObject({ ok: true });

    const events: readonly InputEvent[] = [
      mouseWheel(1),
      mouseWheel(1),
      mouseWheel(1),
      { type: "key", key: "q", modifiers: [], routeGeneration: "0" },
      mouseWheel(1),
      mouseWheel(1),
    ];
    const results = await host.dispatchBatchAsync(events);

    expect(results).toHaveLength(events.length);
    expect(trace).toEqual(["wheel:3", "keyboard", "wheel:2"]);
    expect(results.map(receiptEventType)).toEqual([
      "mouse",
      "mouse",
      "mouse",
      "key",
      "mouse",
      "mouse",
    ]);
  });

  it("bounds a same-direction wheel burst while retaining every receipt", () => {
    const { dispatcher, host } = hostFixture();
    const deltas: number[] = [];
    expect(
      dispatcher.addListener(2n, "target", (event) => recordWheelDelta(deltas, event)),
    ).toMatchObject({ ok: true });
    const events = Array.from({ length: 130 }, () => mouseWheel(1));

    const results = host.dispatchBatch(events);

    expect(results).toHaveLength(events.length);
    expect(deltas).toEqual([64, 64, 2]);
    expect(Math.max(...deltas)).toBeLessThanOrEqual(64);
    expect(deltas.reduce((total, delta) => total + delta, 0)).toBe(events.length);
  });

  it("does not coalesce direction changes or unauthorized modal wheel input", () => {
    const { host, listenerCounts } = nestedModalMouseFixture();
    const upper = host.dispatchBatch([
      mouseWheel(1, 7, 1),
      mouseWheel(-1, 7, 1),
      mouseWheel(1, 7, 1),
    ]);
    expect(upper).toHaveLength(3);
    expect(upper).toMatchObject([
      { ok: true, value: { targetId: 20n } },
      { ok: true, value: { targetId: 20n } },
      { ok: true, value: { targetId: 20n } },
    ]);
    expect(listenerCounts.get(20n)).toBe(3);

    const root = host.dispatchBatch([
      mouseWheel(1, 13, 1),
      mouseWheel(1, 13, 1),
      mouseWheel(1, 13, 1),
    ]);
    expect(root).toMatchObject([
      { ok: true, value: { targetId: null } },
      { ok: true, value: { targetId: null } },
      { ok: true, value: { targetId: null } },
    ]);
    expect(listenerCounts.get(1n)).toBe(0);
  });

  it("routes primary and secondary modal backdrop clicks without stealing interior focus", () => {
    const { focus, gestures, host, invocations } = modalMouseFixture();
    const primaryBackdrop = host.dispatchBatch(mouseClick("primary", 5));
    expect(primaryBackdrop[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "dialog.close" },
        pointer: { activated: true },
      },
    });
    const secondaryBackdrop = host.dispatchBatch(mouseClick("secondary", 5));
    expect(secondaryBackdrop[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "dialog.close" },
        pointer: { activated: true },
      },
    });
    const interior = host.dispatchBatch(mouseClick("primary", 2));
    expect(interior[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "dialog.submit" },
        pointer: { activated: true },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "dialog.close",
      "dialog.close",
      "dialog.submit",
    ]);
    expect(gestures).toEqual([
      "activate:primary",
      "activate:primary",
      "context:secondary",
      "context:secondary",
      "activate:primary",
      "activate:primary",
    ]);
    expect(focus.state.focusedNodeId).toBe(10n);
  });

  it("keeps secondary modal backdrop routing in async dispatch", async () => {
    const { focus, gestures, host, invocations } = modalMouseFixture({
      onCommandAsync: async () => {
        await Promise.resolve();
      },
    });
    const primaryBackdrop = await host.dispatchBatchAsync(mouseClick("primary", 5));
    expect(primaryBackdrop[1]).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "dialog.close" } },
    });
    const secondaryBackdrop = await host.dispatchBatchAsync(mouseClick("secondary", 5));
    expect(secondaryBackdrop[1]).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "dialog.close" } },
    });
    const interior = await host.dispatchBatchAsync(mouseClick("primary", 2));
    expect(interior[1]).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "dialog.submit" } },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "dialog.close",
      "dialog.close",
      "dialog.submit",
    ]);
    expect(gestures).toEqual([
      "activate:primary",
      "activate:primary",
      "context:secondary",
      "context:secondary",
      "activate:primary",
      "activate:primary",
    ]);
    expect(focus.state.focusedNodeId).toBe(10n);
  });

  it("authorizes only the top nested modal tree and keeps lower and root targets inert", () => {
    const { focus, host, invocations, listenerCounts } = nestedModalMouseFixture();

    const lowerPanel = host.dispatchBatch(mouseClick("primary", 1));
    const lowerBackdrop = host.dispatchBatch(mouseClick("primary", 4));
    expect(lowerPanel[1]).toMatchObject({
      ok: true,
      value: { handled: false, targetId: null, command: null },
    });
    expect(lowerBackdrop[1]).toMatchObject({
      ok: true,
      value: { handled: false, targetId: null, command: null },
    });

    const upperBackdropPrimary = host.dispatchBatch(mouseClick("primary", 10));
    const upperBackdropSecondary = host.dispatchBatch(mouseClick("secondary", 10));
    const upperPanel = host.dispatchBatch(mouseClick("primary", 7));
    const root = host.dispatchBatch(mouseClick("primary", 13));
    expect(upperBackdropPrimary[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 21n,
        command: { commandId: "upper.backdrop" },
      },
    });
    expect(upperBackdropSecondary[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 21n,
        command: { commandId: "upper.backdrop" },
      },
    });
    expect(upperPanel[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 20n,
        command: { commandId: "upper.submit" },
      },
    });
    expect(root[1]).toMatchObject({
      ok: true,
      value: { handled: false, targetId: null, command: null },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "upper.backdrop",
      "upper.backdrop",
      "upper.submit",
    ]);
    expect([...listenerCounts.entries()]).toEqual([
      [1n, 0],
      [10n, 0],
      [11n, 0],
      [20n, 2],
      [21n, 4],
    ]);
    expect(focus.state.focusedNodeId).toBe(20n);
  });

  it("rejects a lower modal target paired with an active upper owner", () => {
    const { host, invocations, listenerCounts } = nestedModalMouseFixture();
    expect(
      host.replaceArtifacts({
        hitRegions: [
          {
            targetId: 11n,
            ownerId: 20n,
            rect: { column: 0, row: 0, width: 3, height: 2 },
            layer: "modal",
            paintOrder: 4,
            visible: true,
            pointerEvents: "auto",
          },
        ],
      }),
    ).toEqual({ ok: true, value: true });

    expect(host.dispatchBatch(mouseClick("primary", 1))).toMatchObject([
      { ok: true, value: { targetId: null, pointer: { targetId: null } } },
      { ok: true, value: { targetId: null, command: null } },
    ]);
    expect(invocations).toEqual([]);
    expect(listenerCounts.get(11n)).toBe(0);
  });

  it("rejects pointer capture of a lower modal target while an upper modal is active", () => {
    const { host, listenerCounts } = nestedModalMouseFixture();
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;10;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 21n, pointer: { captured: false } },
    });
    expect(host.capturePointer(11n)).toMatchObject({
      ok: false,
      error: { operation: "interaction.pointer.capture" },
    });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;4;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: null, pointer: { captured: false } },
    });
    expect(listenerCounts.get(11n)).toBe(0);
  });

  it("authorizes a non-focusable top-modal backdrop but not lower capture targets", () => {
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const targets = [
      {
        nodeId: 1n,
        parentId: null,
        layer: "content" as const,
        focusable: true,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 10n,
        parentId: null,
        layer: "modal" as const,
        focusable: false,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 11n,
        parentId: 10n,
        layer: "modal" as const,
        focusable: false,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 12n,
        parentId: 10n,
        layer: "modal" as const,
        focusable: true,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 20n,
        parentId: 10n,
        layer: "modal" as const,
        focusable: false,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 21n,
        parentId: 20n,
        layer: "modal" as const,
        focusable: false,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 22n,
        parentId: 20n,
        layer: "modal" as const,
        focusable: true,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
    ];
    for (const target of targets) {
      expect(
        dispatcher.registerTarget({
          ...target,
          disabled: false,
          pointerEvents: "auto",
          visible: true,
        }),
      ).toEqual({ ok: true, value: true });
    }
    const focusScopes = [
      { id: "root", nodeIds: [1n] },
      { id: "lower", modal: true, nodeIds: [12n], parentId: "root" },
      { id: "upper", modal: true, nodeIds: [22n], parentId: "lower" },
    ] as const;
    expect(focus.replaceScopes(focusScopes)).toEqual({ ok: true, value: true });
    expect(focus.pushModal("lower")).toEqual({ ok: true, value: 1n });
    expect(focus.focus(12n)).toEqual({ ok: true, value: 12n });
    expect(focus.pushModal("upper")).toEqual({ ok: true, value: 12n });
    expect(focus.focus(22n)).toEqual({ ok: true, value: 22n });
    const scopes: PointerAuthorizationScopes = { focusScopes, targets };

    expect(isPointerTargetAllowed(focus, dispatcher, 21n, 20n, scopes)).toBe(true);
    expect(isPointerTargetAllowed(focus, dispatcher, 22n, 20n, scopes)).toBe(true);
    expect(isPointerTargetAllowed(focus, dispatcher, 11n, 10n, scopes)).toBe(false);
    expect(isPointerTargetAllowed(focus, dispatcher, 12n, 12n, scopes)).toBe(false);
    expect(isPointerTargetAllowed(focus, dispatcher, 1n, 1n, scopes)).toBe(false);
    expect(isPointerTargetAllowed(focus, dispatcher, 11n, 20n, scopes)).toBe(false);

    const interactionTargets = targets.map((target) => ({
      ...target,
      disabled: false,
      pointerEvents: "auto" as const,
      visible: true,
    }));
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher,
      focus,
      hitTester: new HitTester(),
    });
    expect(
      host.replaceArtifacts({
        accessibility: accessibilityFixture(),
        bindings: [],
        focusOrder: [1n, 12n, 22n],
        focusScopes,
        hitRegions: [
          {
            targetId: 21n,
            ownerId: 21n,
            rect: { column: 0, row: 0, width: 2, height: 1 },
            layer: "modal",
            paintOrder: 2,
            visible: true,
            pointerEvents: "auto",
          },
          {
            targetId: 11n,
            ownerId: 11n,
            rect: { column: 2, row: 0, width: 2, height: 1 },
            layer: "modal",
            paintOrder: 1,
            visible: true,
            pointerEvents: "auto",
          },
        ],
        parents: interactionTargets.map(({ nodeId, parentId }) => ({
          childId: nodeId,
          parentId,
        })),
        sceneRevision: "1",
        sessionGeneration: "1",
        targets: interactionTargets,
      }),
    ).toEqual({ ok: true, value: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;1;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 21n, pointer: { captured: false } },
    });
    expect(host.capturePointer(11n)).toMatchObject({
      error: { operation: "interaction.pointer.capture" },
      ok: false,
    });
    expect(host.capturePointer(21n)).toEqual({ ok: true, value: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;8;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 21n, pointer: { captured: true } },
    });
    expect(focus.popModal()).toEqual({ ok: true, value: 12n });
    expect(isPointerTargetAllowed(focus, dispatcher, 11n, 10n, scopes)).toBe(true);
    expect(isPointerTargetAllowed(focus, dispatcher, 21n, 20n, scopes)).toBe(false);
  });

  it("keeps a captured top-modal pointer alive until the modal closes", () => {
    const { focus, host, listenerCounts } = nestedModalMouseFixture();
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;7;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 20n, pointer: { captured: false } },
    });
    expect(host.capturePointer(20n)).toEqual({ ok: true, value: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;13;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 20n, pointer: { captured: true } },
    });
    expect(focus.popModal()).toEqual({ ok: true, value: 10n });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;13;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: null, pointer: { captured: false } },
    });
    expect([...listenerCounts.entries()]).toEqual([
      [1n, 0],
      [10n, 0],
      [11n, 0],
      [20n, 2],
      [21n, 0],
    ]);
  });

  it("keeps background pointer and keyboard input inert while a modal is active", () => {
    const { focus, host, invocations } = modalMouseFixture();
    const background = host.dispatchBatch(mouseClick("primary", 9));
    expect(background[0]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null },
    });
    expect(background[1]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null, command: null },
    });
    expect(host.dispatch(firstEvent(parse("?")))).toMatchObject({
      ok: true,
      value: { handled: false, command: null },
    });
    expect(invocations).toEqual([]);
    expect(focus.state.focusedNodeId).toBe(10n);
  });
});
