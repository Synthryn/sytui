import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { type CommandInvocation } from "../../src/core/interaction-shared.ts";
import { type InputMouseEvent } from "../../src/host/index.ts";

import {
  escape,
  hostFixture,
  parse,
  firstEvent,
  mouseWheel,
  textInputHostFixture,
} from "./interaction-host-support.ts";

describe("SyTUI input interaction host", () => {
  it("pins synchronous Kitty associated text to the original focus", () => {
    const inserted: string[] = [];
    const { focus, host } = textInputHostFixture(
      () => {
        expect(focus.focus(3n)).toEqual({ ok: true, value: 3n });
        return false;
      },
      (event) => {
        inserted.push(event.text);
        return true;
      },
      false,
    );
    const event = firstEvent(parse(`${escape}[97;1:1;65:33u`));
    const result = host.dispatch(event);
    expect(result).toMatchObject({
      ok: true,
      value: {
        route: "text",
        handled: true,
        targetId: 2n,
      },
    });
    expect(inserted).toEqual(["A!"]);
    expect(focus.state.focusedNodeId).toBe(3n);
  });

  it("pins asynchronous Kitty associated text to the original focus", async () => {
    const inserted: string[] = [];
    const { focus, host } = textInputHostFixture(
      () => {
        expect(focus.focus(3n)).toEqual({ ok: true, value: 3n });
        return false;
      },
      (event) => {
        inserted.push(event.text);
        return true;
      },
      true,
    );
    const event = firstEvent(parse(`${escape}[97;1:1;65:33u`));
    const result = await host.dispatchAsync(event);
    expect(result).toMatchObject({
      ok: true,
      value: {
        route: "text",
        handled: true,
        targetId: 2n,
      },
    });
    expect(inserted).toEqual(["A!"]);
    expect(focus.state.focusedNodeId).toBe(3n);
  });

  it("does not invoke async-only handlers from synchronous dispatch", () => {
    let started = false;
    const { focus, host } = hostFixture({
      onCommandAsync: () => {
        started = true;
        return Promise.reject(new Error("must not start"));
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(host.dispatch(firstEvent(parse("\r")))).toMatchObject({
      ok: false,
      error: {
        code: "interaction-event-failed",
        operation: "interaction.input.command",
        received: ["an asynchronous command handler is configured"],
      },
    });
    expect(started).toBe(false);
  });

  it.each(["text", "paste"] as const)(
    "awaits the async %s handler before completing dispatch",
    async (type) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const calls: string[] = [];
      const held = async (value: string) => {
        entered.resolve();
        await release.promise;
        calls.push(value);
      };
      const { host } = hostFixture({ onTextAsync: held, onPasteAsync: held });
      let settled = false;
      const dispatched = host
        .dispatchAsync({ type, text: "typed", routeGeneration: "0" })
        .finally(() => {
          settled = true;
        });
      await entered.promise;
      await setImmediate();
      expect(settled).toBe(false);
      release.resolve();
      await expect(dispatched).resolves.toMatchObject({
        ok: true,
        value: { route: type, handled: true },
      });
      expect(calls).toEqual(["typed"]);
    },
  );

  it("returns sanitized failures from rejected async handlers", async () => {
    const { focus, host } = hostFixture({
      onCommandAsync: async () => {
        await Promise.resolve();
        throw new Error("secret async state");
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const result = await host.dispatchAsync(firstEvent(parse("\r")));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", redacted: true },
    });
    expect(JSON.stringify(result)).not.toContain("secret async state");
  });

  it("normalizes raw terminal arrows and tab to command vocabulary", () => {
    const { focus, host } = hostFixture();
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(host.dispatch(firstEvent(parse(`${escape}[B`)))).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "button.activate" } },
    });
    expect(host.dispatch(firstEvent(parse("\t")))).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "button.activate" } },
    });
  });

  it("routes a printable shortcut through commands for non-text targets", () => {
    const { focus, host } = hostFixture();
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(host.dispatch(firstEvent(parse("q")))).toMatchObject({
      ok: true,
      value: {
        route: "keyboard",
        handled: true,
        event: { type: "key", key: "q" },
        command: { commandId: "button.activate", inputRoute: "keyboard" },
      },
    });
  });

  it("gives a Kitty hyper key to the key handler and to no command", () => {
    const commandsSeen: string[] = [];
    const keysSeen: string[] = [];
    const { focus, host } = hostFixture({
      onKey: (event) => {
        keysSeen.push([...event.modifiers, event.key].join("+"));
        return event.key !== "q";
      },
      onCommand: (invocation) => {
        commandsSeen.push(invocation.commandId);
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    const press = (key: string, ...held: readonly ("ctrl" | "hyper" | "shift")[]) =>
      host.dispatch({ type: "key", key, modifiers: held, routeGeneration: "0" });
    expect(press("q", "hyper")).toMatchObject({ ok: true, value: { handled: false } });
    expect(press("Enter", "hyper", "ctrl")).toMatchObject({ ok: true, value: { handled: true } });
    // Neither moves the focus nor leaves it.
    expect(press("Tab", "hyper", "shift")).toMatchObject({ ok: true, value: { command: null } });
    expect(press("Escape", "hyper")).toMatchObject({ ok: true, value: { command: null } });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(keysSeen).toEqual(["hyper+q", "hyper+ctrl+Enter", "hyper+shift+Tab", "hyper+Escape"]);
    expect(commandsSeen).toEqual([]);
  });

  it("matches a Kitty super key against commands like any other modifier", () => {
    const { commands, focus, host } = hostFixture();
    expect(
      commands.register({
        id: "button.super",
        title: "super button",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [{ key: "q", modifiers: ["super"] }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(
      host.dispatch({ type: "key", key: "q", modifiers: ["super"], routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { command: { commandId: "button.super" } } });
  });

  it("keeps native IME commits on the text route for non-text targets", () => {
    const committed: string[] = [];
    const { focus, host } = hostFixture({
      onText: (value) => {
        committed.push(value);
        return true;
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(
      host.dispatch({
        type: "text",
        text: "再入力",
        composition: "end",
        compositionCursor: 3,
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: true,
      value: { route: "text", handled: true, keyboard: null },
    });
    expect(committed).toEqual(["再入力"]);
  });

  it("redacts thrown app handler messages", () => {
    const { focus, host } = hostFixture({
      onCommand: () => {
        throw new Error("secret application state");
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const result = host.dispatch(firstEvent(parse("\r")));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", redacted: true },
    });
    expect(JSON.stringify(result)).not.toContain("secret application state");
  });

  it("routes mouse activation through focus, hit ownership, and release", () => {
    const { focus, host, seen } = hostFixture();
    const events = parse(`${escape}[<0;3;2M${escape}[<0;3;2m`);
    const results = host.dispatchBatch(events);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: 2n },
    });
    expect(results[1]).toMatchObject({
      ok: true,
      value: {
        route: "pointer",
        handled: true,
        targetId: 2n,
        command: { commandId: "button.activate", inputRoute: "pointer" },
        pointer: { activated: true, cancelled: false },
      },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(seen).toEqual(["pointer", "pointer"]);
  });

  it("dispatches drag and wheel command metadata through the parser-backed host", () => {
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
    expect(
      commands.register({
        id: "canvas.scroll",
        title: "scroll canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "scroll", button: null }],
      }),
    ).toMatchObject({ ok: true });

    const dragResults = host.dispatchBatch(
      parse(`${escape}[<0;3;2M${escape}[<48;6;3M${escape}[<48;6;3m`),
    );
    expect(dragResults).toHaveLength(3);
    expect(dragResults[1]).toMatchObject({
      ok: true,
      value: {
        route: "pointer",
        handled: true,
        command: {
          commandId: "canvas.drag",
          gesture: "drag",
          pointer: {
            phase: "move",
            column: 5,
            row: 2,
            deltaColumn: 3,
            deltaRow: 1,
            modifiers: ["control"],
          },
        },
      },
    });

    const wheelResults = host.dispatchBatch(parse(`${escape}[<80;4;3M${escape}[<80;4;3M`));
    expect(wheelResults).toHaveLength(2);
    expect(wheelResults[0]).toMatchObject({
      ok: true,
      value: {
        route: "pointer",
        handled: true,
        command: {
          commandId: "canvas.scroll",
          gesture: "scroll",
          pointer: {
            phase: "wheel",
            column: 3,
            row: 2,
            deltaColumn: 0,
            deltaRow: -2,
            modifiers: ["control"],
          },
        },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "canvas.drag",
      "button.activate",
      "canvas.scroll",
    ]);
    expect(invocations.slice(0, 2).map((invocation) => invocation.pointer?.phase)).toEqual([
      "move",
      "release",
    ]);
  });

  it("keeps drag and context ownership when a release omits the button", () => {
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

    expect(
      host.dispatch({
        type: "mouse",
        action: "press",
        button: "primary",
        column: 3,
        row: 1,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({ ok: true });
    expect(
      host.dispatch({
        type: "mouse",
        action: "move",
        button: "primary",
        column: 4,
        row: 2,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "canvas.drag", button: "primary", gesture: "drag" },
      },
    });
    expect(
      host.dispatch({
        type: "mouse",
        action: "release",
        button: "none",
        column: 4,
        row: 2,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "button.activate", button: "primary", gesture: "activate" },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "canvas.drag",
      "button.activate",
    ]);

    expect(
      commands.register({
        id: "button.context",
        title: "open button context",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "context", button: "secondary" }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      host.dispatch({
        type: "mouse",
        action: "press",
        button: "secondary",
        column: 3,
        row: 1,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({ ok: true });
    expect(
      host.dispatch({
        type: "mouse",
        action: "release",
        button: "none",
        column: 3,
        row: 1,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "button.context", button: "secondary", gesture: "context" },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "canvas.drag",
      "button.activate",
      "button.context",
    ]);
  });

  it("captures drag routes before leaving a divider or scroll hit region", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      commands.register({
        id: "split-pane.resize",
        title: "resize split pane",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    const results = host.dispatchBatch(
      parse(`${escape}[<0;3;2M${escape}[<32;40;20M${escape}[<32;40;20m`),
    );
    expect(results).toHaveLength(3);
    expect(results[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 2n,
        command: {
          commandId: "split-pane.resize",
          gesture: "drag",
          pointer: {
            phase: "move",
            column: 39,
            row: 19,
            deltaColumn: 37,
            deltaRow: 18,
            modifiers: [],
          },
        },
        pointer: { captured: true },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "split-pane.resize",
      "split-pane.resize",
    ]);
  });

  it("forwards unclaimed mouse phases through the host and facade bridge", async () => {
    const seen: InputMouseEvent[] = [];
    const { host } = hostFixture({
      onMouse: (event) => {
        seen.push(event);
        return true;
      },
    });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;6;3M`)))).toMatchObject({
      ok: true,
      value: { handled: true, pointer: { ownerId: 2n, targetId: 2n }, targetId: 2n },
    });
    expect(
      host.dispatch({
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 4,
        row: 2,
        delta: -1,
        modifiers: ["alt"],
        routeGeneration: "0",
      }),
    ).toMatchObject({ ok: true, value: { handled: true } });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ action: "move", column: 5, row: 2 });
    expect(seen[1]).toMatchObject({ action: "wheel", delta: -1, modifiers: ["alt"] });

    const asyncSeen: InputMouseEvent[] = [];
    const asyncFixture = hostFixture({
      onMouseAsync: (event) => {
        asyncSeen.push(event);
        return true;
      },
    });
    expect(
      await asyncFixture.host.dispatchAsync({
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 4,
        row: 2,
        delta: 1,
        modifiers: ["ctrl", "shift"],
        routeGeneration: "0",
      }),
    ).toMatchObject({ ok: true, value: { handled: true } });
    expect(asyncSeen[0]).toMatchObject({ modifiers: ["ctrl", "shift"], delta: 1 });
  });

  it("continues renderer pointer selection after custom and failed widget routes", () => {
    const phases: string[] = [];
    const custom = hostFixture({
      onMouse: () => true,
      onPointerContinuation: (event) => {
        phases.push(event.action);
        return true;
      },
    });
    expect(custom.host.dispatch(firstEvent(parse(`${escape}[<0;3;1M`)))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(custom.host.dispatch(firstEvent(parse(`${escape}[<32;4;1M`)))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(custom.host.dispatch(firstEvent(parse(`${escape}[<32;20;1m`)))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(phases).toEqual(["move", "release"]);

    const failedPhases: string[] = [];
    const failed = hostFixture({
      onCommand: () => {
        throw new Error("widget release failed");
      },
      onPointerContinuation: (event) => {
        failedPhases.push(event.action);
        return true;
      },
    });
    expect(failed.host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({
      ok: true,
    });
    expect(failed.host.dispatch(firstEvent(parse(`${escape}[<0;3;2m`)))).toMatchObject({
      ok: false,
      error: { operation: "interaction.input.command" },
    });
    expect(failedPhases).toEqual(["release"]);
  });

  it("forwards every coalesced wheel sample to fallback mouse handlers", async () => {
    const seen: InputMouseEvent[] = [];
    const fixture = hostFixture({
      onMouse: (event) => {
        seen.push(event);
        return true;
      },
    });
    const events = [mouseWheel(1), mouseWheel(1), mouseWheel(-1)];
    expect(fixture.host.dispatchBatch(events)).toHaveLength(events.length);
    expect(seen.map((event) => event.delta)).toEqual([1, 1, -1]);

    const asyncSeen: InputMouseEvent[] = [];
    const asyncFixture = hostFixture({
      onMouseAsync: (event) => {
        asyncSeen.push(event);
        return true;
      },
    });
    expect(await asyncFixture.host.dispatchBatchAsync(events)).toHaveLength(events.length);
    expect(asyncSeen.map((event) => event.delta)).toEqual([1, 1, -1]);
  });

  it("rejects zero-delta wheel samples before semantic dispatch", () => {
    const invocations: CommandInvocation[] = [];
    const seen: InputMouseEvent[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
      onMouse: (event) => {
        seen.push(event);
        return true;
      },
    });
    expect(
      commands.register({
        id: "canvas.scroll",
        title: "scroll canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "scroll", button: null }],
      }),
    ).toMatchObject({ ok: true });

    expect(host.dispatch(mouseWheel(0))).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null, command: null, pointer: null },
    });
    expect(invocations).toEqual([]);
    expect(seen).toEqual([]);
  });
});
