import { describe, expect, it } from "vitest";

import {
  DEFAULT_COMPOSITE_TIMEOUT_MS,
  MAX_COMPOSITE_TIMEOUT_MS,
  type CommandContext,
  type KeyStroke,
} from "../../src/core/interaction-shared.ts";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type CompositeKeyRouterOptions } from "../../src/core/interaction-composite.ts";
import {
  InputInteractionHost,
  TerminalInputDecoder,
  type InputInteractionHostOptions,
  type InputEvent,
} from "../../src/host/index.ts";

function compositeKeyEvent(key: string): InputEvent {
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

function firstEvent(events: readonly InputEvent[]): InputEvent {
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

type ChordHostOptions = Partial<
  Pick<InputInteractionHostOptions, "onKey" | "onKeyAsync" | "onText" | "onTextAsync">
> &
  Readonly<{
    readonly route?: readonly KeyStroke[];
    readonly disabled?: boolean;
    readonly focusScopeId?: string;
    readonly targetId?: bigint;
    readonly contextPredicate?: (context: CommandContext) => boolean;
  }>;

function chordHost(
  now: () => number,
  timeoutMs?: number,
  options: ChordHostOptions = {},
): InputInteractionHost {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const route = options.route ?? [{ key: "g" }, { key: "g" }];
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
      ...(options.disabled === undefined ? {} : { disabled: options.disabled }),
      ...(options.focusScopeId === undefined ? {} : { focusScopeId: options.focusScopeId }),
      ...(options.contextPredicate === undefined
        ? {}
        : { contextPredicate: options.contextPredicate }),
      targetId: options.targetId ?? 2n,
      keyboardRoutes: [{ keys: route }],
    }),
  ).toMatchObject({ ok: true });
  expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
  return new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester: new HitTester(),
    compositeKeyRouterOptions: routerOptions(now, timeoutMs),
    ...(options.onKey === undefined ? {} : { onKey: options.onKey }),
    ...(options.onKeyAsync === undefined ? {} : { onKeyAsync: options.onKeyAsync }),
    ...(options.onText === undefined ? {} : { onText: options.onText }),
    ...(options.onTextAsync === undefined ? {} : { onTextAsync: options.onTextAsync }),
  });
}

describe("SyTUI live composite-key timeout", () => {
  it.each([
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

  it("waits for the second stroke when the time-out is 0", () => {
    let now = 0;
    const host = chordHost(() => now, 0);
    host.dispatch(compositeKeyEvent("g"));

    now = MAX_COMPOSITE_TIMEOUT_MS * 10;
    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: { command: { commandId: "palette.open" } },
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
    const events = new TerminalInputDecoder().feed("gg", { atMs: 10 });

    expect(events).toEqual([{ type: "text", text: "gg", routeGeneration: "0" }]);
    expect(host.dispatch(firstEvent(events))).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, command: { commandId: "palette.open" } },
    });
  });

  it("dispatches adjacent classic printable strokes through async routing", async () => {
    const host = chordHost(() => 10, 25);
    const event = firstEvent(new TerminalInputDecoder().feed("gg", { atMs: 10 }));

    await expect(host.dispatchAsync(event)).resolves.toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, command: { commandId: "palette.open" } },
    });
  });

  it("routes a raw Ctrl+X then N chord through split PTY input", () => {
    const host = chordHost(() => 10, 25, {
      route: [{ key: "x", modifiers: ["control"] }, { key: "n" }],
    });
    const parser = new TerminalInputDecoder();
    const first = parser.feed(Uint8Array.of(0x18), { atMs: 10 });
    const second = parser.feed(Uint8Array.of(0x6e), { atMs: 11 });

    expect(first).toEqual([
      { type: "key", key: "x", modifiers: ["ctrl"], eventType: "press", routeGeneration: "0" },
    ]);
    expect(second).toEqual([{ type: "text", text: "n", routeGeneration: "0" }]);
    expect(host.dispatch(firstEvent(first))).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, command: null },
    });
    expect(host.dispatch(firstEvent(second))).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, command: { commandId: "palette.open" } },
    });
  });

  it.each([
    ["modified", { route: [{ key: "g", modifiers: ["control"] }, { key: "g" }] }],
    [
      "modified suffix",
      { route: [{ key: "g" }, { key: "g" }, { key: "x", modifiers: ["control"] }] },
    ],
    ["disabled", { disabled: true }],
    ["different target", { targetId: 3n }],
    ["different focus scope", { focusScopeId: "other" }],
    ["context predicate", { contextPredicate: () => false }],
  ] as const)("keeps an ineligible %s composite as text", (_label, options) => {
    const keys: string[] = [];
    const text: string[] = [];
    const host = chordHost(() => 10, 25, {
      ...options,
      onKey: (event) => {
        keys.push(event.key);
        return true;
      },
      onText: (event) => {
        text.push(event.text);
        return true;
      },
    });

    expect(
      host.dispatch(firstEvent(new TerminalInputDecoder().feed("gg", { atMs: 10 }))),
    ).toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    expect(keys).toEqual([]);
    expect(text).toEqual(["gg"]);
  });

  it("stops synchronous classic replay when the first key handler closes the host", () => {
    const keys: string[] = [];
    const text: string[] = [];
    let host: InputInteractionHost;
    host = chordHost(() => 10, 25, {
      onKey: (event) => {
        keys.push(event.key);
        void host.close();
        return false;
      },
      onText: (event) => {
        text.push(event.text);
        return true;
      },
    });

    expect(
      host.dispatch(firstEvent(new TerminalInputDecoder().feed("gg", { atMs: 10 }))),
    ).toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false },
    });
    expect(keys).toEqual(["g"]);
    expect(text).toEqual([]);
  });

  it("stops asynchronous classic replay when the first key handler cancels dispatch", async () => {
    const keys: string[] = [];
    const text: string[] = [];
    let host: InputInteractionHost;
    host = chordHost(() => 10, 25, {
      onKeyAsync: async (event) => {
        keys.push(event.key);
        await Promise.resolve();
        void host.cancelPendingDispatches();
        return false;
      },
      onTextAsync: (event) => {
        text.push(event.text);
        return true;
      },
    });

    await expect(
      host.dispatchAsync(firstEvent(new TerminalInputDecoder().feed("gg", { atMs: 10 }))),
    ).resolves.toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false },
    });
    expect(keys).toEqual(["g"]);
    expect(text).toEqual([]);
  });

  it("returns ignored when a synchronous text handler closes an unrelated burst", () => {
    const text: string[] = [];
    let host: InputInteractionHost;
    host = chordHost(() => 10, 25, {
      route: [{ key: "z" }, { key: "z" }],
      onText: (event) => {
        text.push(event.text);
        void host.close();
        return true;
      },
    });

    expect(
      host.dispatch(firstEvent(new TerminalInputDecoder().feed("gg", { atMs: 10 }))),
    ).toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false },
    });
    expect(text).toEqual(["gg"]);
  });

  it("returns ignored when an asynchronous text handler closes an unrelated burst", async () => {
    const text: string[] = [];
    let host: InputInteractionHost;
    host = chordHost(() => 10, 25, {
      route: [{ key: "z" }, { key: "z" }],
      onTextAsync: async (event) => {
        text.push(event.text);
        await Promise.resolve();
        void host.close();
        return true;
      },
    });

    await expect(
      host.dispatchAsync(firstEvent(new TerminalInputDecoder().feed("gg", { atMs: 10 }))),
    ).resolves.toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false },
    });
    expect(text).toEqual(["gg"]);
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
