import { describe, expect, it } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";

import { CompositeKeyRouter, KeyboardRouter } from "../../src/core/interaction-keyboard.ts";
import { inspectKeymap } from "../../src/core/interaction-keymap.ts";
import {
  DEFAULT_COMPOSITE_TIMEOUT_MS,
  MAX_COMPOSITE_TIMEOUT_MS,
  MAX_INTERACTION_COMMANDS,
  type StoredCommand,
} from "../../src/core/interaction-shared.ts";
import { context, stroke, pointerTarget, unhandledResult } from "./interaction-support.ts";

describe("SyTUI interaction kernel", () => {
  it("exposes the same deterministic leader inspection through the keyboard router", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }),
    ).toMatchObject({ ok: true });
    const composites = new CompositeKeyRouter({ now: () => 10 });
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });

    expect(router.compositeInspection).toMatchObject({
      contractCount: 1,
      pending: [{ key: "k", modifiers: ["control"] }],
      contracts: [
        {
          id: "palette.open:sequence:0",
          signature: "control+k>p",
          display: "Ctrl+K P",
        },
      ],
      pendingDisplay: "Ctrl+K",
    });
    expect(Object.isFrozen(router.compositeInspection)).toBe(true);
  });

  it("resolves an eligible exact route before a longer prefix", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    expect(
      composites.register({
        id: "leader.exact",
        commandId: "leader.toggle",
        sequence: [stroke("k", ["control"])],
      }),
    ).toMatchObject({ ok: true });
    expect(
      composites.register({
        id: "leader.prefix",
        commandId: "leader.palette",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toEqual({
      resolution: {
        status: "match",
        contractId: "leader.exact",
        commandId: "leader.toggle",
      },
      sequence: [{ key: "k", modifiers: ["control"] }],
    });
    expect(composites.pending).toEqual([]);
    expect(composites.resolve([stroke("k", ["control"])], new Set(["leader.palette"]))).toEqual({
      status: "prefix",
      contractId: "leader.prefix",
    });
  });

  it("keeps overlapping route resolution deterministic regardless of registration order", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true });
    expect(
      composites.register({
        id: "z.exact",
        commandId: "z.command",
        sequence: [stroke("k", ["control"])],
      }),
    ).toMatchObject({ ok: true });
    expect(
      composites.register({
        id: "a.exact",
        commandId: "a.command",
        sequence: [stroke("k", ["control"])],
      }),
    ).toMatchObject({ ok: true });
    expect(
      composites.register({
        id: "z.prefix",
        commandId: "z.long",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });
    expect(
      composites.register({
        id: "a.prefix",
        commandId: "a.long",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.resolve([stroke("k", ["control"])])).toEqual({
      status: "match",
      contractId: "a.exact",
      commandId: "a.command",
    });
    expect(composites.resolve([stroke("k", ["control"]), stroke("p")])).toEqual({
      status: "match",
      contractId: "a.prefix",
      commandId: "a.long",
    });
  });

  it("does not mistake a textual key prefix for a composite sequence prefix", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true });
    expect(
      composites.register({
        id: "leader.word",
        commandId: "leader.word",
        sequence: [stroke("kebab")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.resolve([stroke("k")])).toEqual({ status: "none" });
    expect(composites.advance(stroke("k"))).toEqual({
      resolution: { status: "none" },
      sequence: [{ key: "k", modifiers: [] }],
    });
    expect(composites.pending).toEqual([]);
    expect(composites.resolve([stroke("kebab")])).toEqual({
      status: "match",
      contractId: "leader.word",
      commandId: "leader.word",
    });
  });

  it("keeps the timeout bounded and preserves modified Escape routes", () => {
    let now = 100;
    const composites = new CompositeKeyRouter({
      timeoutMs: Number.MAX_SAFE_INTEGER,
      now: () => now,
    });
    expect(composites.diagnostics().timeoutMs).toBe(MAX_COMPOSITE_TIMEOUT_MS);
    expect(
      composites.register({
        id: "leader.modified-escape",
        commandId: "leader.modified-escape",
        sequence: [stroke("Escape", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("Escape", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.pending).toEqual([{ key: "escape", modifiers: ["control"] }]);
    now = 100 + MAX_COMPOSITE_TIMEOUT_MS;
    expect(composites.pending).toEqual([]);

    const invalidTimeout = new CompositeKeyRouter({ timeoutMs: Number.NaN, now: () => 0 });
    expect(invalidTimeout.diagnostics().timeoutMs).toBe(DEFAULT_COMPOSITE_TIMEOUT_MS);
  });

  it("exposes layered keymaps and generated multi-stroke legend metadata", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "editor.palette",
        title: "open editor palette",
        source: "focused-component",
        layer: "editor",
        focusScopeId: "editor",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "app.help",
        title: "show help",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("?")] }],
      }).ok,
    ).toBe(true);

    expect(registry.layers().map((layer) => layer.id)).toEqual(["editor", "application"]);
    expect(registry.legendMetadata({ ...context, focusScopeId: "editor" })).toMatchObject([
      {
        commandId: "app.help",
        active: true,
        routes: [{ signature: "?", display: "?", multiStroke: false }],
      },
      {
        commandId: "editor.palette",
        active: true,
        layer: "editor",
        routes: [
          {
            signature: "control+k>p",
            display: "Ctrl+K P",
            multiStroke: true,
            sequence: [
              { key: "k", modifiers: ["control"] },
              { key: "p", modifiers: [] },
            ],
          },
        ],
      },
    ]);
    expect(registry.inspect({ ...context, focusScopeId: "other" }).layers).toMatchObject([
      { id: "editor", active: false },
      { id: "application", active: true },
    ]);
    const inspection = registry.inspect({ ...context, focusScopeId: "editor" });
    expect(inspection.truncated).toBe(false);
    expect(inspection.layers[0]).not.toHaveProperty("commands");
    expect(Object.isFrozen(inspection)).toBe(true);
    expect(Object.isFrozen(inspection.legend)).toBe(true);
    expect(Object.isFrozen(inspection.legend[1]?.routes)).toBe(true);
    expect(Object.isFrozen(inspection.legend[1]?.routes[0]?.sequence)).toBe(true);
  });

  it("marks predicate-gated keymap entries inactive and contains predicate failures", () => {
    let predicateCalls = 0;
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "editor.only",
        title: "editor action",
        source: "focused-component",
        focusScopeId: "editor",
        contextPredicate: () => {
          predicateCalls += 1;
          return false;
        },
        keyboardRoutes: [{ keys: [stroke("e")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "other.throwing",
        title: "other action",
        source: "application",
        contextPredicate: () => {
          throw new Error("unrelated");
        },
        keyboardRoutes: [{ keys: [stroke("o")] }],
      }).ok,
    ).toBe(true);

    const inspection = registry.inspect({ ...context, focusScopeId: "editor" });
    expect(inspection.legend).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "editor.only", active: false }),
        expect.objectContaining({ commandId: "other.throwing", active: false }),
      ]),
    );
    expect(inspection.layers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "focused-component", active: false }),
        expect.objectContaining({ id: "application", active: false }),
      ]),
    );
    expect(predicateCalls).toBe(1);
  });

  it("diagnoses leader prefix overlaps while preserving exact-match precedence", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "leader.toggle",
        title: "toggle palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"])] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "leader.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(registry.diagnostics()).toMatchObject([
      {
        kind: "prefix",
        signature: "control+k",
        conflictingSignature: "control+k>p",
      },
    ]);

    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    expect(
      composites.replace([
        {
          id: "leader.toggle",
          commandId: "leader.toggle",
          sequence: [stroke("k", ["control"])],
        },
        {
          id: "leader.open",
          commandId: "leader.open",
          sequence: [stroke("k", ["control"]), stroke("p")],
        },
      ]),
    ).toMatchObject({ ok: true });
    expect(composites.diagnostics().conflicts).toMatchObject([
      {
        kind: "prefix",
        signature: "control+k",
        conflictingSignature: "control+k>p",
        contractId: "leader.toggle",
        conflictingContractId: "leader.open",
      },
    ]);
    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "match", contractId: "leader.toggle" },
    });
  });

  it("reports exact and prefix composite conflicts in deterministic order", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true });
    expect(
      composites.replace([
        {
          id: "z.exact",
          commandId: "z.command",
          sequence: [stroke("k")],
        },
        {
          id: "a.exact",
          commandId: "a.command",
          sequence: [stroke("k")],
        },
        {
          id: "leader",
          commandId: "leader.command",
          sequence: [stroke("k"), stroke("p")],
        },
      ]),
    ).toMatchObject({ ok: true });

    expect(composites.diagnostics().conflicts).toEqual([
      {
        kind: "exact",
        signature: "k",
        conflictingSignature: "k",
        contractId: "a.exact",
        conflictingContractId: "z.exact",
        commandId: "a.command",
        conflictingCommandId: "z.command",
      },
      {
        kind: "prefix",
        signature: "k",
        conflictingSignature: "k>p",
        contractId: "a.exact",
        conflictingContractId: "leader",
        commandId: "a.command",
        conflictingCommandId: "leader.command",
      },
      {
        kind: "prefix",
        signature: "k",
        conflictingSignature: "k>p",
        contractId: "z.exact",
        conflictingContractId: "leader",
        commandId: "z.command",
        conflictingCommandId: "leader.command",
      },
    ]);
  });

  it("serves cached composite conflicts and inspection until the contracts change", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true });
    const first = { id: "a", commandId: "a.command", sequence: [stroke("k")] };
    const second = { id: "b", commandId: "b.command", sequence: [stroke("k")] };
    expect(composites.replace([first])).toMatchObject({ ok: true });
    expect(composites.conflicts()).toEqual([]);
    expect(composites.conflicts()).toBe(composites.conflicts());
    expect(composites.inspect().contracts).toBe(composites.inspect().contracts);

    expect(composites.register(second)).toMatchObject({ ok: true });
    expect(composites.conflicts()).toHaveLength(1);
    expect(composites.inspect().contracts.map((contract) => contract.id)).toEqual(["a", "b"]);

    expect(composites.replace([first])).toMatchObject({ ok: true });
    expect(composites.conflicts()).toEqual([]);
    expect(composites.inspect().contracts.map((contract) => contract.id)).toEqual(["a"]);

    composites.clear();
    expect(composites.inspect().contracts).toEqual([]);
  });

  it("bounds untrusted keymap inspection output and marks truncation", () => {
    const commands: StoredCommand[] = [];
    for (let index = 0; index < MAX_INTERACTION_COMMANDS + 1; index += 1) {
      commands.push({
        definition: {
          id: `command.${index}`,
          title: `command ${index}`,
          source: "application",
        },
        keyboard: ["a"],
        keyboardSequences: [[stroke("a")]],
        pointer: [],
      });
    }

    const inspection = inspectKeymap(1, commands, []);
    expect(inspection.truncated).toBe(true);
    expect(inspection.legend.length).toBeLessThanOrEqual(MAX_INTERACTION_COMMANDS);
    expect(inspection.layers).toHaveLength(1);
    expect(inspection.layers[0]?.commandIds.length).toBeLessThanOrEqual(MAX_INTERACTION_COMMANDS);
    expect(inspection.layers[0]?.bindings.length).toBeLessThanOrEqual(MAX_INTERACTION_COMMANDS);
  });

  it("clears a pending leader when its focused semantic scope changes", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "editor.palette",
        title: "open editor palette",
        source: "focused-component",
        focusScopeId: "editor",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusScopeId: "editor" },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(composites.pending).toHaveLength(1);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("p")] },
        { ...context, focusScopeId: "other" },
      ),
    ).toEqual(unhandledResult(2n, "unmatched-route"));
    expect(composites.pending).toEqual([]);
  });

  it("integrates a pending composite sequence with keyboard dispatch", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ now: () => 0 });
    expect(
      composites.register({
        id: "leader.palette",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }).ok,
    ).toBe(true);
    const received: string[] = [];
    expect(dispatcher.addListener(2n, "target", (event) => received.push(event.kind)).ok).toBe(
      true,
    );
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toEqual({
      ok: true,
      value: { targetId: 2n, command: null, event: null, handled: true },
    });
    expect(router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, context)).toMatchObject({
      ok: true,
      value: {
        targetId: 2n,
        handled: true,
        command: {
          commandId: "palette.open",
          sequence: [
            { key: "k", modifiers: ["control"] },
            { key: "p", modifiers: [] },
          ],
        },
      },
    });
    expect(received).toEqual(["keyboard"]);
    expect(composites.pending).toEqual([]);
  });

  it("keeps exact routes and focus-scope precedence deterministic with overlaps", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(10n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "app.palette",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.palette",
        title: "open focused palette",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "modal.palette",
        title: "open modal palette",
        source: "modal-scope",
        targetId: 10n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);

    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusedNodeId: 2n },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(router.compositeDiagnostics).toMatchObject({
      pending: [{ key: "k", modifiers: ["control"] }],
      contractCount: 3,
    });
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("p")] },
        { ...context, focusedNodeId: 2n },
      ),
    ).toMatchObject({ ok: true, value: { command: { commandId: "focused.palette" } } });

    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusedNodeId: 10n, modalScopeId: "dialog" },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("p")] },
        { ...context, focusedNodeId: 10n, modalScopeId: "dialog" },
      ),
    ).toMatchObject({ ok: true, value: { command: { commandId: "modal.palette" } } });
  });

  it("keeps a valid longer prefix when an exact predicate is false", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    let predicateCalls = 0;
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "context.exact",
        title: "context exact",
        source: "application",
        contextPredicate: () => {
          predicateCalls += 1;
          return false;
        },
        keyboardRoutes: [{ keys: [stroke("k", ["control"])] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "context.prefix",
        title: "context prefix",
        source: "application",
        contextPredicate: () => {
          predicateCalls += 1;
          return true;
        },
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(predicateCalls).toBe(2);
    expect(composites.pending).toEqual([{ key: "k", modifiers: ["control"] }]);
    expect(router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, context)).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "context.prefix" } },
    });
    expect(predicateCalls).toBe(3);
  });

  it("keeps a valid longer prefix when the false exact predicate is registered later", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "context.prefix",
        title: "context prefix",
        source: "application",
        contextPredicate: () => true,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "context.exact",
        title: "context exact",
        source: "application",
        contextPredicate: () => false,
        keyboardRoutes: [{ keys: [stroke("k", ["control"])] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(composites.pending).toEqual([{ key: "k", modifiers: ["control"] }]);
    expect(router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, context)).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "context.prefix" } },
    });
  });

  it("does not evaluate standalone retry predicates while a pending route resolves", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    let unrelatedCalls = 0;
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        contextPredicate: () => true,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "standalone.p",
        title: "standalone p",
        source: "application",
        contextPredicate: () => {
          unrelatedCalls += 1;
          throw new Error("standalone retry must not run");
        },
        keyboardRoutes: [{ keys: [stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    const keyboardContext = { ...context, focusedNodeId: null };

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, keyboardContext),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(composites.pending).toEqual([{ key: "k", modifiers: ["control"] }]);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, keyboardContext),
    ).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "palette.open" } },
    });
    expect(unrelatedCalls).toBe(0);
  });

  it("does not let an unrelated throwing predicate poison keyboard input", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "unrelated.throwing",
        title: "unrelated throwing route",
        source: "application",
        contextPredicate: () => {
          throw new Error("not this key");
        },
        keyboardRoutes: [{ keys: [stroke("x")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "ordinary.action",
        title: "ordinary action",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    const result = new KeyboardRouter(registry, new EventDispatcher()).dispatch(
      { kind: "keyboard", sequence: [stroke("a")] },
      { ...context, focusedNodeId: null },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "ordinary.action" }, handled: true },
    });
  });

  it("does not evaluate a lower-precedence throwing predicate after a match", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    let lowerCalls = 0;
    let higherCalls = 0;
    expect(
      registry.register({
        id: "application.throwing",
        title: "application fallback",
        source: "application",
        contextPredicate: () => {
          lowerCalls += 1;
          throw new Error("the higher-precedence route must win");
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.action",
        title: "focused action",
        source: "focused-component",
        contextPredicate: () => {
          higherCalls += 1;
          return true;
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    const keyboardContext = { ...context, focusedNodeId: null };

    expect(
      new KeyboardRouter(registry, dispatcher).dispatch(
        { kind: "keyboard", sequence: [stroke("a")] },
        keyboardContext,
      ),
    ).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.action" }, handled: true },
    });
    expect(higherCalls).toBe(1);
    expect(lowerCalls).toBe(0);

    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("a")] }, keyboardContext),
    ).toMatchObject({ ok: true, value: { commandId: "focused.action" } });
    expect(higherCalls).toBe(2);
    expect(lowerCalls).toBe(0);
  });
});
