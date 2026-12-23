import { describe, expect, it } from "vitest";
import { CommandRegistry, normalizeKeyStroke } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { CompositeKeyRouter, KeyboardRouter } from "../../src/core/interaction-keyboard.ts";

import { isKnownKeyName } from "../../src/core/interaction-shared.ts";
import {
  context,
  stroke,
  pointerTarget,
  requireInvocation,
  unhandledResult,
} from "./interaction-support.ts";

describe("SyTUI interaction kernel", () => {
  it("normalizes terminal key aliases before matching routes", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "navigation.next",
        title: "next item",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("ArrowDown")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "navigation.tab",
        title: "next field",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("Tab")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("down")] }, context),
    ).toMatchObject({ ok: true, value: { commandId: "navigation.next" } });
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("tab")] }, context),
    ).toMatchObject({ ok: true, value: { commandId: "navigation.tab" } });
  });

  it("recognizes named terminal keys when reporting unhandled routes", () => {
    expect(isKnownKeyName("Enter")).toBe(true);
    expect(isKnownKeyName("ContextMenu")).toBe(true);
    expect(isKnownKeyName("F13")).toBe(true);
    expect(isKnownKeyName("MysteryKey")).toBe(false);
  });

  it("canonicalizes command to Super and option to Alt", () => {
    const commandStroke = { key: "k", modifiers: ["super" as const] };
    const optionStroke = { key: "p", modifiers: ["alt" as const] };
    Object.defineProperty(commandStroke.modifiers, 0, { value: "command" });
    Object.defineProperty(optionStroke.modifiers, 0, { value: "option" });
    expect(normalizeKeyStroke(commandStroke)).toMatchObject({
      ok: true,
      value: { key: "k", modifiers: ["super"] },
    });
    expect(normalizeKeyStroke(optionStroke)).toMatchObject({
      ok: true,
      value: { key: "p", modifiers: ["alt"] },
    });
  });

  it("carries an immutable normalized keyboard match through the invocation", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "navigation.next",
        title: "next item",
        source: "application",
        keyboardRoutes: [
          {
            keys: [stroke("ArrowDown", ["shift"]), stroke("Enter", ["control"])],
          },
        ],
      }).ok,
    ).toBe(true);
    const sequence = [stroke("ArrowDown", ["shift"]), stroke("Return", ["control"])];
    const result = registry.dispatch({ kind: "keyboard", sequence, targetId: 2n }, context);

    expect(result).toMatchObject({
      ok: true,
      value: {
        commandId: "navigation.next",
        inputRoute: "keyboard",
        key: "enter",
        modifiers: ["control"],
        sequence: [
          { key: "down", modifiers: ["shift"] },
          { key: "enter", modifiers: ["control"] },
        ],
      },
    });
    const invocation = requireInvocation(result);
    expect(Object.isFrozen(invocation)).toBe(true);
    expect(Object.isFrozen(invocation.sequence)).toBe(true);
    expect(Object.isFrozen(invocation.sequence?.[0])).toBe(true);
    expect(Object.isFrozen(invocation.modifiers)).toBe(true);
    expect(invocation.sequence).not.toBe(sequence);
  });

  it("carries an immutable pointer gesture and button through the invocation", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "menu.open",
        title: "open menu",
        source: "application",
        pointerRoutes: [{ gesture: "context", button: "secondary" }],
      }).ok,
    ).toBe(true);

    const result = registry.dispatch(
      { kind: "pointer", gesture: "context", button: "secondary", targetId: 2n },
      { ...context, inputRoute: "pointer" },
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        button: "secondary",
        commandId: "menu.open",
        gesture: "context",
        inputRoute: "pointer",
      },
    });
    expect(Object.isFrozen(requireInvocation(result))).toBe(true);
  });

  it("carries bounded pointer phase, coordinates, deltas, and modifiers", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "application",
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }).ok,
    ).toBe(true);

    const result = registry.dispatch(
      {
        kind: "pointer",
        gesture: "drag",
        button: "primary",
        targetId: 2n,
        pointer: {
          phase: "move",
          column: 12,
          row: 7,
          deltaColumn: 2,
          deltaRow: -1,
          modifiers: ["control"],
        },
      },
      { ...context, inputRoute: "pointer" },
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        commandId: "canvas.drag",
        inputRoute: "pointer",
        modifiers: ["control"],
        pointer: {
          phase: "move",
          column: 12,
          row: 7,
          deltaColumn: 2,
          deltaRow: -1,
          modifiers: ["control"],
        },
      },
    });
    const invocation = requireInvocation(result);
    expect(Object.isFrozen(invocation)).toBe(true);
    expect(Object.isFrozen(invocation.pointer)).toBe(true);
    expect(Object.isFrozen(invocation.pointer?.modifiers)).toBe(true);
  });

  it("rejects unbounded pointer metadata before route matching", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "canvas.scroll",
        title: "scroll canvas",
        source: "application",
        pointerRoutes: [{ gesture: "scroll" }],
      }).ok,
    ).toBe(true);

    expect(
      registry.dispatch(
        {
          kind: "pointer",
          gesture: "scroll",
          button: null,
          pointer: {
            phase: "wheel",
            column: 1_000_001,
            row: 1,
            deltaColumn: 0,
            deltaRow: 1,
            modifiers: [],
          },
        },
        { ...context, inputRoute: "pointer" },
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "interaction-command-invalid", operation: "interaction.command.pointer" },
    });
  });

  it("allows equal routes for distinct target and context domains", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "left.activate",
        title: "activate left",
        source: "focused-component",
        targetId: 1n,
        keyboardRoutes: [{ keys: [stroke("enter")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "right.activate",
        title: "activate right",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("enter")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(registry.diagnostics()).toEqual([]);
    expect(
      registry.register({
        id: "editor.activate",
        title: "activate editor",
        source: "focused-component",
        targetId: 1n,
        contextDomain: "editor",
        keyboardRoutes: [{ keys: [stroke("escape")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "palette.activate",
        title: "activate palette",
        source: "focused-component",
        targetId: 1n,
        contextDomain: "palette",
        keyboardRoutes: [{ keys: [stroke("escape")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "editor.other",
        title: "activate editor twice",
        source: "focused-component",
        targetId: 1n,
        contextDomain: "editor",
        keyboardRoutes: [{ keys: [stroke("escape")] }],
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });

    expect(
      registry.dispatch(
        { kind: "keyboard", sequence: [stroke("enter")], targetId: 1n },
        { ...context, focusedNodeId: 1n },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "left.activate", targetId: 1n } });
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: 2n },
        { ...context, focusedNodeId: 2n, inputRoute: "pointer" },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "right.activate", targetId: 2n } });
  });

  it("keeps an explicit no-target route separate from target-specific routes", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "global.activate",
        title: "activate globally",
        source: "focused-component",
        targetId: null,
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }),
    ).toMatchObject({ ok: true });
    expect(registry.diagnostics()).toEqual([]);
    expect(
      registry.dispatch(
        { kind: "keyboard", sequence: [stroke("enter")], targetId: 2n },
        { ...context, focusedNodeId: 2n },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "button.activate", targetId: 2n } });
    expect(
      registry.dispatch(
        { kind: "keyboard", sequence: [stroke("enter")], targetId: null },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "global.activate", targetId: null } });
  });

  it("redacts thrown listener messages in interaction errors", () => {
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(
      dispatcher.addListener(1n, "target", () => {
        throw new Error("secret");
      }).ok,
    ).toBe(true);
    const result = dispatcher.dispatch(1n, { kind: "programmatic", commandId: "test" });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", redacted: true },
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("routes a focused key and leaves an unmatched key unhandled", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(focus.registerScope({ id: "main", nodeIds: [2n] }).ok).toBe(true);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(
      registry.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }).ok,
    ).toBe(true);
    const router = new KeyboardRouter(registry, dispatcher);
    const received: string[] = [];
    expect(
      dispatcher.addListener(2n, "target", (event) => received.push(event.kind)),
    ).toMatchObject({ ok: true });

    const handled = router.dispatch(
      { kind: "keyboard", sequence: [stroke("enter")] },
      { ...context, focusedNodeId: 2n },
    );
    expect(handled).toMatchObject({
      ok: true,
      value: { handled: true, targetId: 2n, command: { commandId: "button.activate" } },
    });
    expect(received).toEqual(["keyboard"]);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("escape")] },
        { ...context, focusedNodeId: 2n },
      ),
    ).toEqual(unhandledResult(2n, "unmatched-route"));
  });

  it("bubbles an unmatched key to its connected ancestor without shadowing focus", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(10n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(20n, 10n)).ok).toBe(true);
    expect(
      registry.register({
        id: "dialog.close",
        title: "close dialog",
        source: "modal-scope",
        targetId: 10n,
        keyboardRoutes: [{ keys: [stroke("escape")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "query.clear",
        title: "clear query",
        source: "modal-scope",
        targetId: 20n,
        keyboardRoutes: [{ keys: [stroke("escape")] }],
      }).ok,
    ).toBe(true);
    const router = new KeyboardRouter(registry, dispatcher);
    const modalContext = {
      ...context,
      focusedNodeId: 20n,
      modalScopeId: "modal",
    };

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("escape")] }, modalContext),
    ).toMatchObject({
      ok: true,
      value: { handled: true, targetId: 20n, command: { commandId: "query.clear" } },
    });

    expect(registry.unregister("query.clear")).toMatchObject({ ok: true });
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("escape")] }, modalContext),
    ).toMatchObject({
      ok: true,
      value: { handled: true, targetId: 10n, command: { commandId: "dialog.close" } },
    });
  });

  it("does not route keyboard input to a disabled focused target", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(dispatcher.registerTarget(pointerTarget(2n, null, true)).ok).toBe(true);
    expect(focus.registerScope({ id: "main", nodeIds: [2n] }).ok).toBe(true);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(
      registry.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }).ok,
    ).toBe(true);
    const received: string[] = [];
    expect(dispatcher.addListener(2n, "target", (event) => received.push(event.kind)).ok).toBe(
      true,
    );

    const result = new KeyboardRouter(registry, dispatcher).dispatch(
      { kind: "keyboard", sequence: [stroke("enter")] },
      { ...context, focusedNodeId: 2n },
    );
    expect(result).toEqual(unhandledResult(2n, "no-focused-target"));
    expect(received).toEqual([]);
  });

  it("uses one command registry with deterministic precedence and conflict diagnostics", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "app.open",
        title: "open",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("Enter")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "modal.open",
        title: "open modal",
        source: "modal-scope",
        keyboardRoutes: [{ keys: [stroke("Enter")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);

    const selected = registry.dispatch({ kind: "keyboard", sequence: [stroke("Enter")] }, context);
    expect(selected).toMatchObject({
      ok: true,
      value: { commandId: "modal.open", inputRoute: "keyboard" },
    });
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: null },
        { ...context, inputRoute: "pointer" },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "modal.open", inputRoute: "pointer" } });
    expect(registry.diagnostics()).toEqual([
      {
        input: "keyboard",
        signature: "enter",
        winner: "modal.open",
        loser: "app.open",
        winnerSource: "modal-scope",
        loserSource: "application",
      },
      {
        input: "pointer",
        signature: "activate:primary",
        winner: "modal.open",
        loser: "app.open",
        winnerSource: "modal-scope",
        loserSource: "application",
      },
    ]);

    const conflict = registry.register({
      id: "other.open",
      title: "other",
      source: "application",
      keyboardRoutes: [{ sequence: [stroke("Enter")] }],
    });
    expect(conflict).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });
  });

  it("validates programmatic arguments and supports bounded composite contracts", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "editor.goto",
        title: "go to line",
        source: "focused-component",
        argumentSchema: {
          fields: [{ name: "line", kind: "number", required: true }],
        },
      }).ok,
    ).toBe(true);
    const invocation = registry.dispatch(
      { kind: "programmatic", commandId: "editor.goto", arguments: { line: 12 } },
      { ...context, inputRoute: "programmatic" },
    );
    expect(invocation).toMatchObject({
      ok: true,
      value: { commandId: "editor.goto", arguments: { line: 12 } },
    });
    const invalid = registry.dispatch(
      { kind: "programmatic", commandId: "editor.goto", arguments: { line: "12" } },
      { ...context, inputRoute: "programmatic" },
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: "interaction-command-invalid" } });

    const composites = new CompositeKeyRouter();
    expect(
      composites.register({
        id: "leader",
        commandId: "palette.open",
        sequence: [stroke("Control+K"), stroke("P")],
      }),
    ).toEqual({
      ok: true,
      value: true,
    });
    expect(composites.resolve([stroke("Control+K")])).toEqual({
      status: "prefix",
      contractId: "leader",
    });
    expect(composites.resolve([stroke("Control+K"), stroke("P")])).toEqual({
      status: "match",
      contractId: "leader",
      commandId: "palette.open",
    });
  });

  it("advances bounded composite prefixes and retries a mismatched stroke", () => {
    const composites = new CompositeKeyRouter({ now: () => 0 });
    expect(
      composites.register({
        id: "leader.palette",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toEqual({
      resolution: { status: "prefix", contractId: "leader.palette" },
      sequence: [{ key: "k", modifiers: ["control"] }],
    });
    expect(composites.pending).toEqual([{ key: "k", modifiers: ["control"] }]);
    expect(composites.advance(stroke("x"))).toEqual({
      resolution: { status: "none" },
      sequence: [{ key: "x", modifiers: [] }],
    });
    expect(composites.pending).toEqual([]);
    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.advance(stroke("p"))).toEqual({
      resolution: { status: "match", contractId: "leader.palette", commandId: "palette.open" },
      sequence: [
        { key: "k", modifiers: ["control"] },
        { key: "p", modifiers: [] },
      ],
    });
    expect(composites.pending).toEqual([]);
  });

  it("expires an incomplete sequence using an injected monotonic clock", () => {
    let now = 10;
    const composites = new CompositeKeyRouter({ timeoutMs: 25, now: () => now });
    expect(
      composites.register({
        id: "leader.palette",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.diagnostics()).toMatchObject({
      pending: [{ key: "k", modifiers: ["control"] }],
      pendingSince: 10,
      pendingDeadline: 35,
      timeoutMs: 25,
    });
    now = 35;
    expect(composites.pending).toEqual([]);
    expect(composites.advance(stroke("p"))).toEqual({
      resolution: { status: "none" },
      sequence: [{ key: "p", modifiers: [] }],
    });
  });

  it("does not extend a pending leader when the injected clock rolls back", () => {
    let now = 100;
    const composites = new CompositeKeyRouter({ timeoutMs: 25, now: () => now });
    expect(
      composites.register({
        id: "leader.deep",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p"), stroke("d")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    now = 0;
    expect(composites.advance(stroke("p"))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.diagnostics()).toMatchObject({
      pending: [
        { key: "k", modifiers: ["control"] },
        { key: "p", modifiers: [] },
      ],
      pendingSince: 100,
      pendingDeadline: 125,
    });
    now = 124;
    expect(composites.pending).toHaveLength(2);
    now = 125;
    expect(composites.pending).toEqual([]);
  });

  it("clears a pending sequence on Escape without swallowing the key", () => {
    const composites = new CompositeKeyRouter({ now: () => 0 });
    expect(
      composites.register({
        id: "leader.palette",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });
    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.advance(stroke("Escape"))).toEqual({
      resolution: { status: "none" },
      sequence: [{ key: "escape", modifiers: [] }],
    });
    expect(composites.pending).toEqual([]);
  });

  it("rejects prefix-overlapping composite contracts and exposes a stable keyboard legend", () => {
    const composites = new CompositeKeyRouter();
    expect(
      composites.register({
        id: "leader",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }).ok,
    ).toBe(true);
    expect(
      composites.register({
        id: "leader.short",
        commandId: "palette.toggle",
        sequence: [stroke("k", ["control"])],
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });

    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "z.last",
        title: "last",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("z")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "a.first",
        title: "first",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(registry.legend()).toEqual([
      { commandId: "a.first", label: "first", keys: ["a"], disabled: false },
      { commandId: "z.last", label: "last", keys: ["z"], disabled: false },
    ]);
  });

  it("exposes one immutable composite inspection snapshot for leader UIs", () => {
    let now = 10;
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => now });
    expect(
      composites.replace([
        {
          id: "z.palette",
          commandId: "palette.open",
          sequence: [stroke("k", ["control"]), stroke("p")],
        },
        {
          id: "a.help",
          commandId: "help.open",
          sequence: [stroke("?")],
        },
      ]),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    const inspection = composites.inspect();
    expect(inspection).toMatchObject({
      contractCount: 2,
      pending: [{ key: "k", modifiers: ["control"] }],
      pendingDisplay: "Ctrl+K",
      pendingSince: 10,
      pendingDeadline: 1_010,
      contracts: [
        { id: "a.help", signature: "?", display: "?" },
        { id: "z.palette", signature: "control+k>p", display: "Ctrl+K P" },
      ],
      conflicts: [],
    });
    expect(Object.isFrozen(inspection)).toBe(true);
    expect(Object.isFrozen(inspection.contracts)).toBe(true);
    expect(Object.isFrozen(inspection.contracts[1]?.sequence)).toBe(true);
    now = 1_010;
    expect(composites.inspect().pending).toEqual([]);
  });
});
