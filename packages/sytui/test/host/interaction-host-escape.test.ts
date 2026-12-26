import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type CommandInvocation } from "../../src/core/interaction-shared.ts";
import {
  InputInteractionHost,
  TerminalInputDecoder,
  type InputInteractionKeyHandler,
  type InputEvent,
} from "../../src/host/index.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

const escape = String.fromCharCode(0x1b);

function parse(input: string): readonly InputEvent[] {
  return new TerminalInputDecoder().feed(input, { atMs: 1 });
}

function firstEvent(events: readonly InputEvent[]): InputEvent {
  const event = events.at(0);
  if (event === undefined) throw new Error("input fixture did not produce an event");
  return event;
}

function keyHostFixture(onKey?: InputInteractionKeyHandler) {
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
  const host = new InputInteractionHost(
    omitUndefined({ commands, dispatcher, focus, hitTester, onKey }),
  );
  return { focus, host };
}

describe("SyTUI input interaction host Escape routing", () => {
  it("consumes Tab and Shift+Tab focus movement and Escape as cancellation", () => {
    const { focus, host } = keyHostFixture(() => false);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(
      host.dispatch({ type: "key", key: "tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { handled: true } });
    expect(focus.state.focusedNodeId).toBe(3n);
    expect(
      host.dispatch({ type: "key", key: "TaB", modifiers: ["shift"], routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { handled: true } });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(host.dispatch(firstEvent(parse(`${escape}[1;2Z`)))).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, event: { key: "Tab", modifiers: ["shift"] } },
    });
    focus.registerEscape({ id: "editor", kind: "editing" });
    expect(
      host.dispatch({ type: "key", key: "escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, command: null },
    });
    expect(focus.state.escapeIds).toEqual([]);
  });

  it("routes parser Escape from a focused child to its modal ancestor action", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    for (const target of [
      {
        nodeId: 10n,
        parentId: null,
        layer: "modal" as const,
        focusable: true,
      },
      {
        nodeId: 20n,
        parentId: 10n,
        layer: "modal" as const,
        focusable: true,
      },
    ]) {
      expect(
        dispatcher.registerTarget({
          ...target,
          visible: true,
          pointerEvents: "auto",
          disabled: false,
        }),
      ).toMatchObject({ ok: true });
    }
    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [] },
        { id: "dialog", nodeIds: [10n, 20n], modal: true, parentId: "root" },
      ]),
    ).toMatchObject({ ok: true });
    expect(focus.pushModal("dialog")).toMatchObject({ ok: true });
    expect(focus.focus(20n)).toMatchObject({ ok: true });
    expect(
      commands.register({
        id: "dialog.close",
        title: "close dialog",
        source: "modal-scope",
        targetId: 10n,
        keyboardRoutes: [{ keys: [{ key: "Escape" }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      commands.register({
        id: "query.clear",
        title: "clear query",
        source: "modal-scope",
        targetId: 20n,
        keyboardRoutes: [{ keys: [{ key: "Escape" }] }],
      }),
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

    const parser = new TerminalInputDecoder({
      limits: { sequenceTimeoutMs: 10, standaloneEscapeTimeoutMs: 10 },
    });
    expect(parser.feed(escape, { atMs: 1 })).toEqual([]);
    expect(host.dispatch(firstEvent(parser.advance(11)))).toMatchObject({
      ok: true,
      value: {
        route: "keyboard",
        handled: true,
        targetId: 20n,
        command: { commandId: "query.clear" },
        keyboard: { targetId: 20n, command: { commandId: "query.clear" } },
      },
    });
    expect(invocations).toHaveLength(1);
    expect(focus.state.modalScopeIds).toEqual(["dialog"]);
    expect(commands.unregister("query.clear")).toMatchObject({ ok: true });
    expect(
      host.dispatch({ type: "key", key: "escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: {
        route: "keyboard",
        handled: true,
        targetId: 10n,
        command: { commandId: "dialog.close" },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "query.clear",
      "dialog.close",
    ]);
    expect(focus.state.modalScopeIds).toEqual(["dialog"]);
  });

  it("routes modified Tab and Escape chords to the custom key handler", () => {
    const seen: string[] = [];
    const { focus, host } = keyHostFixture((event) => {
      seen.push(`${event.key}:${event.modifiers.join(",")}`);
      return true;
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const chord = (key: string, modifier: "ctrl" | "alt" | "meta") =>
      host.dispatch({ type: "key", key, modifiers: [modifier], routeGeneration: "0" });
    chord("tab", "ctrl");
    chord("tab", "alt");
    chord("escape", "meta");

    expect(seen).toEqual(["tab:ctrl", "tab:alt", "escape:meta"]);
  });
});
