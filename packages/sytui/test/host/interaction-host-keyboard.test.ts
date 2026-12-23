import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import {
  EventDispatcher,
  type SyntheticInteractionEvent,
} from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  type InputInteractionAsyncCommandHandler,
  type InputInteractionCommandHandler,
  type InputEvent,
} from "../../src/host/index.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";
import { escape, firstEvent, parse } from "./interaction-host-support.ts";

function compositeKeyEvent(value: string): InputEvent {
  return {
    type: "key",
    key: value,
    shiftedKey: value,
    baseLayoutKey: value,
    modifiers: [],
    eventType: "press",
    routeGeneration: "0",
  };
}

function keyboardHostFixture(
  overrides: Readonly<{
    readonly onCommand?: InputInteractionCommandHandler;
    readonly onCommandAsync?: InputInteractionAsyncCommandHandler;
    readonly focusScopeId?: string | null;
  }> = {},
) {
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
  expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "button.activate",
      title: "activate button",
      source: "focused-component",
      ...(overrides.focusScopeId === undefined ? {} : { focusScopeId: overrides.focusScopeId }),
      keyboardRoutes: [
        { keys: [{ key: "Enter" }] },
        { keys: [{ key: "ArrowDown" }] },
        { keys: [{ key: "Tab" }] },
        { keys: [{ key: "q" }] },
      ],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
  ).toMatchObject({ ok: true });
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
    ]),
  ).toMatchObject({ ok: true });
  const seen: string[] = [];
  expect(
    dispatcher.addListener(2n, "target", (event: SyntheticInteractionEvent) => {
      seen.push(event.kind);
    }),
  ).toMatchObject({ ok: true });
  const host = new InputInteractionHost(
    omitUndefined({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: overrides.onCommand,
      onCommandAsync: overrides.onCommandAsync,
    }),
  );
  return { commands, focus, host, seen };
}

describe("SyTUI input interaction host keyboard dispatch", () => {
  it.each([
    ["matching", "main", { commandId: "button.activate" }],
    ["mismatched", "other", null],
    ["none", null, null],
  ] as const)(
    "%s focus scope controls keyboard command dispatch",
    (_label, focusScopeId, expectedCommand) => {
      const { focus, host } = keyboardHostFixture({ focusScopeId });
      expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

      const result = host.dispatch(firstEvent(parse("\r")));
      expect(result).toMatchObject({
        ok: true,
        value: { route: "keyboard", command: expectedCommand },
      });
    },
  );

  it("routes keyboard activation to the focused target", () => {
    const { focus, host, seen } = keyboardHostFixture();
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const event = firstEvent(parse("\r"));
    const result = host.dispatch(event);
    expect(result).toMatchObject({
      ok: true,
      value: {
        route: "keyboard",
        handled: true,
        targetId: 2n,
        command: { commandId: "button.activate", inputRoute: "keyboard" },
      },
    });
    expect(seen).toEqual(["keyboard"]);
  });

  it("routes rendered multi-stroke keyboard bindings through a bounded prefix", () => {
    const { commands, focus, host } = keyboardHostFixture();
    expect(
      commands.register({
        id: "palette.open",
        title: "open command palette",
        source: "application",
        targetId: 2n,
        keyboardRoutes: [{ keys: [{ key: "g" }, { key: "g" }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: { handled: true, command: null },
    });
    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "palette.open", inputRoute: "keyboard" },
      },
    });
  });

  it("invokes one typed app handler for keyboard and pointer activations", () => {
    const calls: string[] = [];
    const { focus, host } = keyboardHostFixture({
      onCommand: (invocation) => {
        calls.push(`${invocation.commandId}:${invocation.inputRoute}`);
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(host.dispatch(firstEvent(parse("\r")))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(host.dispatchBatch(parse(`${escape}[<0;3;2M${escape}[<0;3;2m`))).toHaveLength(2);
    expect(calls).toEqual(["button.activate:keyboard", "button.activate:pointer"]);
  });

  it("awaits async command handlers before completing dispatch", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: string[] = [];
    const { focus, host } = keyboardHostFixture({
      onCommandAsync: async (invocation) => {
        entered.resolve();
        await release.promise;
        calls.push(invocation.inputRoute);
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    let settled = false;
    const dispatched = host.dispatchAsync(firstEvent(parse("\r"))).finally(() => {
      settled = true;
    });
    await entered.promise;
    await setImmediate();
    expect(settled).toBe(false);
    release.resolve();
    await expect(dispatched).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(calls).toEqual(["keyboard"]);
  });
});
