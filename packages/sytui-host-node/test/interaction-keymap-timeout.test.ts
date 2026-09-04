import { describe, expect, it } from "vitest";

import {
  DEFAULT_COMPOSITE_TIMEOUT_MS,
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  MAX_COMPOSITE_TIMEOUT_MS,
  type CompositeKeyRouterOptions,
} from "@sytui/core";
import { InputInteractionHost, InputParser, type InputParserEvent } from "../src/index.ts";

function compositeKeyEvent(key: string): InputParserEvent {
  return {
    type: "key",
    key,
    shiftedKey: key,
    baseLayoutKey: key,
    modifiers: [],
    eventType: "press",
    routeGeneration: "0",
  };
}

function firstEvent(events: readonly InputParserEvent[]): InputParserEvent {
  const event = events[0];
  if (event === undefined) throw new Error("classic chord fixture did not produce an event");
  return event;
}

function routerOptions(
  now: () => number,
  timeoutMs: number | undefined,
): CompositeKeyRouterOptions {
  return timeoutMs === undefined ? { now } : { now, timeoutMs };
}

function chordHost(now: () => number, timeoutMs?: number): InputInteractionHost {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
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
      id: "palette.open",
      title: "open command palette",
      source: "application",
      targetId: 2n,
      keyboardRoutes: [{ keys: [{ key: "g" }, { key: "g" }] }],
    }),
  ).toMatchObject({ ok: true });
  expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
  return new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester: new HitTester(),
    compositeKeyRouterOptions: routerOptions(now, timeoutMs),
  });
}

describe("SyTUI live composite-key timeout", () => {
  it.each([
    ["zero", 0, 0],
    ["default", undefined, DEFAULT_COMPOSITE_TIMEOUT_MS],
    ["maximum", Number.MAX_SAFE_INTEGER, MAX_COMPOSITE_TIMEOUT_MS],
  ] as const)("expires a %s chord at its bounded deadline", (_label, requested, deadline) => {
    let now = 0;
    const host = chordHost(() => now, requested);
    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: { handled: true, command: null },
    });

    now = deadline;
    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: { command: null },
    });
  });

  it("dispatches a chord before its configured timeout", () => {
    let now = 10;
    const host = chordHost(() => now, 25);
    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: { handled: true, command: null },
    });

    now = 34;
    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "palette.open" } },
    });
  });

  it("dispatches adjacent classic printable strokes as a chord", () => {
    const host = chordHost(() => 10, 25);
    const events = new InputParser().feed("gg", { atMs: 10 });

    expect(events).toEqual([{ type: "text", text: "gg", routeGeneration: "0" }]);
    expect(host.dispatch(firstEvent(events))).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, command: { commandId: "palette.open" } },
    });
  });

  it("dispatches adjacent classic printable strokes through async routing", async () => {
    const host = chordHost(() => 10, 25);
    const event = firstEvent(new InputParser().feed("gg", { atMs: 10 }));

    await expect(host.dispatchAsync(event)).resolves.toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, command: { commandId: "palette.open" } },
    });
  });

  it("publishes actionable prefix help and clears it on Escape", () => {
    let now = 10;
    const host = chordHost(() => now, 25);
    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: { handled: true, command: null },
    });
    expect(host.snapshot.compositeKey).toMatchObject({
      pending: [{ key: "g", modifiers: [] }],
      pendingDisplay: "G",
      pendingSince: 10,
      pendingDeadline: 35,
      contracts: [expect.objectContaining({ display: "G G" })],
      conflicts: [],
    });

    expect(host.dispatch(compositeKeyEvent("Escape"))).toMatchObject({
      ok: true,
      value: { command: null },
    });
    expect(host.snapshot.compositeKey).toMatchObject({
      pending: [],
      pendingDisplay: null,
      pendingSince: null,
      pendingDeadline: null,
    });
  });
});
