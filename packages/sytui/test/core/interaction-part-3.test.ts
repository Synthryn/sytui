import { describe, expect, it } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher, type InteractionInput } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { CompositeKeyRouter, KeyboardRouter } from "../../src/core/interaction-keyboard.ts";

import { type CommandContext } from "../../src/core/interaction-shared.ts";
import { context, stroke, pointerTarget, unhandledResult } from "./interaction-support.ts";

describe("SyTUI interaction kernel", () => {
  it("short-circuits a lower predicate after a predicate-free exact winner", () => {
    const registry = new CommandRegistry();
    let lowerCalls = 0;
    expect(
      registry.register({
        id: "application.throwing",
        title: "application fallback",
        source: "application",
        contextPredicate: () => {
          lowerCalls += 1;
          throw new Error("the predicate-free route must win");
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.action",
        title: "focused action",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(registry, new EventDispatcher()).dispatch(
      { kind: "keyboard", sequence: [stroke("a")] },
      { ...context, focusedNodeId: null },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.action" }, handled: true },
    });
    expect(lowerCalls).toBe(0);
  });

  it("short-circuits a lower predicate while resolving a predicate-free prefix winner", () => {
    const registry = new CommandRegistry();
    let lowerCalls = 0;
    expect(
      registry.register({
        id: "application.throwing",
        title: "application fallback",
        source: "application",
        contextPredicate: () => {
          lowerCalls += 1;
          throw new Error("the predicate-free prefix must win");
        },
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.palette",
        title: "focused palette",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);

    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, new EventDispatcher(), composites);
    const keyboardContext = { ...context, focusedNodeId: null };
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k")] }, keyboardContext),
    ).toMatchObject({ ok: true, value: { command: null, handled: true } });
    expect(lowerCalls).toBe(0);
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, keyboardContext),
    ).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.palette" }, handled: true },
    });
    expect(lowerCalls).toBe(0);
  });

  it("filters static keyboard scope and target mismatches before winner predicates", () => {
    const registry = new CommandRegistry();
    let filteredCalls = 0;
    expect(
      registry.register({
        id: "application.other-scope",
        title: "other scope fallback",
        source: "application",
        focusScopeId: "other",
        contextPredicate: () => {
          filteredCalls += 1;
          throw new Error("an inactive scope must not be evaluated");
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "application.other-target",
        title: "other target fallback",
        source: "library",
        targetId: 99n,
        contextPredicate: () => {
          filteredCalls += 1;
          throw new Error("an inactive target must not be evaluated");
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.action",
        title: "focused action",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(registry, new EventDispatcher()).dispatch(
      { kind: "keyboard", sequence: [stroke("a")] },
      { ...context, focusedNodeId: null, focusScopeId: "active" },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.action" }, handled: true },
    });
    expect(filteredCalls).toBe(0);
  });

  it("does not evaluate unrelated throwing routes after a predicate-free prefix winner", () => {
    const registry = new CommandRegistry();
    let unrelatedCalls = 0;
    expect(
      registry.register({
        id: "application.other-key",
        title: "other key fallback",
        source: "application",
        contextPredicate: () => {
          unrelatedCalls += 1;
          throw new Error("an unrelated key must not be evaluated");
        },
        keyboardRoutes: [{ keys: [stroke("x")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.palette",
        title: "focused palette",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);

    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, new EventDispatcher(), composites);
    const keyboardContext = { ...context, focusedNodeId: null };
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k")] }, keyboardContext),
    ).toMatchObject({ ok: true, value: { command: null, handled: true } });
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, keyboardContext),
    ).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.palette" }, handled: true },
    });
    expect(unrelatedCalls).toBe(0);
  });

  it("prefers an exact route without evaluating a throwing longer prefix", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    let prefixCalls = 0;
    expect(
      registry.register({
        id: "ordinary.action",
        title: "ordinary action",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "unrelated.prefix",
        title: "unrelated prefix",
        source: "application",
        contextPredicate: () => {
          prefixCalls += 1;
          throw new Error("the exact route must win");
        },
        keyboardRoutes: [{ keys: [stroke("a"), stroke("x")] }],
      }).ok,
    ).toBe(true);
    const router = new KeyboardRouter(
      registry,
      dispatcher,
      new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 }),
    );

    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("a")] },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({
      ok: true,
      value: { command: { commandId: "ordinary.action" }, handled: true },
    });
    expect(prefixCalls).toBe(0);
  });

  it("evaluates eligibility predicates only for matching exact or prefix routes", () => {
    const registry = new CommandRegistry();
    let unrelatedCalls = 0;
    let matchingCalls = 0;
    expect(
      registry.register({
        id: "unrelated.throwing",
        title: "unrelated throwing route",
        source: "application",
        contextPredicate: () => {
          unrelatedCalls += 1;
          throw new Error("not this route");
        },
        keyboardRoutes: [{ keys: [stroke("x")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "matching.prefix",
        title: "matching prefix route",
        source: "application",
        contextPredicate: () => {
          matchingCalls += 1;
          return true;
        },
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);

    expect(
      registry.resolveEligibleKeyboardCommandIds(context, [[stroke("a")]], true),
    ).toMatchObject({ ok: true, value: [] });
    expect(unrelatedCalls).toBe(0);
    expect(matchingCalls).toBe(0);
    expect(
      registry.resolveEligibleKeyboardCommandIds(context, [[stroke("k")]], true),
    ).toMatchObject({ ok: true, value: ["matching.prefix"] });
    expect(unrelatedCalls).toBe(0);
    expect(matchingCalls).toBe(1);
    expect(
      registry.resolveEligibleKeyboardCommandIds(context, [[stroke("k"), stroke("p")]]),
    ).toMatchObject({ ok: true, value: ["matching.prefix"] });
    expect(unrelatedCalls).toBe(0);
    expect(matchingCalls).toBe(2);
  });

  it("does not evaluate longer prefixes for an atomic multi-stroke input", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "ordinary.sequence",
        title: "ordinary sequence",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "unrelated.longer",
        title: "unrelated longer sequence",
        source: "application",
        contextPredicate: () => {
          throw new Error("not this atomic route");
        },
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p"), stroke("q")] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(
      registry,
      new EventDispatcher(),
      new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 }),
    ).dispatch(
      { kind: "keyboard", sequence: [stroke("k"), stroke("p")] },
      { ...context, focusedNodeId: null },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "ordinary.sequence" }, handled: true },
    });
  });

  it("clears a pending sequence when its focused target becomes unavailable", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(composites.pending).toHaveLength(1);

    expect(dispatcher.replaceTargets([pointerTarget(2n, null, true)])).toMatchObject({
      ok: true,
    });
    expect(router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, context)).toEqual(
      unhandledResult(2n, "no-focused-target"),
    );
    expect(composites.pending).toEqual([]);
  });

  it("does not append an atomic multi-stroke input to a pending prefix", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("p"), stroke("p")] },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({ ok: true, value: { handled: false, command: null } });
    expect(composites.pending).toEqual([]);
  });

  it("propagates synthetic events through capture, target, and bubble phases", () => {
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(2n, 1n)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(3n, 2n)).ok).toBe(true);
    const trace: string[] = [];
    dispatcher.addListener(1n, "capture", (event) =>
      trace.push(`capture:${event.currentTargetId}`),
    );
    dispatcher.addListener(2n, "capture", (event) =>
      trace.push(`capture:${event.currentTargetId}`),
    );
    dispatcher.addListener(3n, "target", (event) => {
      trace.push(`target:${event.currentTargetId}`);
      event.preventDefault();
    });
    dispatcher.addListener(2n, "bubble", (event) => {
      trace.push(`bubble:${event.currentTargetId}`);
      event.stopPropagation();
    });
    dispatcher.addListener(1n, "bubble", (event) => trace.push(`bubble:${event.currentTargetId}`));

    const input: InteractionInput = { kind: "programmatic", commandId: "test" };
    const result = dispatcher.dispatch(3n, input);
    expect(result).toMatchObject({ ok: true, value: { path: [3n, 2n, 1n] } });
    expect(trace).toEqual(["capture:1", "capture:2", "target:3", "bubble:2"]);
    expect(result).toMatchObject({
      ok: true,
      value: { event: { defaultPrevented: true, propagationStopped: true } },
    });
  });

  it("keeps focus separate from selection, traps modals, and consumes one Escape action", () => {
    const focus = new FocusManager();
    expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n, 3n] }).ok).toBe(true);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.select(3n, true)).toEqual({ ok: true, value: [3n] });
    expect(focus.move("next")).toEqual({ ok: true, value: 3n });
    expect(focus.state.selectedNodeIds).toEqual([3n]);

    expect(
      focus.registerScope({
        id: "dialog",
        nodeIds: [10n, 11n],
        modal: true,
        parentId: "main",
        invokerId: 2n,
      }).ok,
    ).toBe(true);
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 2n });
    expect(focus.focus(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid" },
    });
    expect(focus.focus(11n)).toEqual({ ok: true, value: 11n });
    expect(focus.handleEscape()).toMatchObject({
      ok: true,
      value: { handled: true, action: { kind: "modal" } },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(focus.state.modalScopeIds).toEqual([]);

    const dismiss = focus.registerEscape({ id: "editor", kind: "editing" });
    expect(dismiss.ok).toBe(true);
    expect(focus.handleEscape()).toMatchObject({ ok: true, value: { action: { id: "editor" } } });
    expect(focus.handleEscape()).toEqual({ ok: true, value: { handled: false, action: null } });
  });

  it("does not route global background commands through an active modal", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(dispatcher.registerTarget(pointerTarget(10n, null)).ok).toBe(true);
    expect(focus.registerScope({ id: "main", nodeIds: [1n] }).ok).toBe(true);
    expect(
      focus.registerScope({ id: "dialog", nodeIds: [10n], modal: true, parentId: "main" }).ok,
    ).toBe(true);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 1n });
    expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });
    expect(
      registry.register({
        id: "background.help",
        title: "background help",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("?")] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(registry, dispatcher).dispatch(
      { kind: "keyboard", sequence: [stroke("?")] },
      {
        focusedNodeId: focus.state.focusedNodeId,
        modalScopeId: "dialog",
        selectedNodeIds: focus.state.selectedNodeIds,
        inputRoute: "keyboard",
      },
    );
    expect(result).toEqual(unhandledResult(10n, "unmatched-route"));
  });

  it("keeps targeted pointer commands available inside an active modal", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "modal.button",
        title: "modal button",
        source: "focused-component",
        targetId: 11n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "background.help",
        title: "background help",
        source: "application",
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);

    const modalContext: CommandContext = {
      focusedNodeId: 10n,
      modalScopeId: "dialog",
      selectedNodeIds: [],
      inputRoute: "pointer",
    };
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: 11n },
        modalContext,
      ),
    ).toMatchObject({ ok: true, value: { commandId: "modal.button", inputRoute: "pointer" } });
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: null },
        modalContext,
      ),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-missing" } });
  });

  it("restores nested modal focus without escaping the remaining modal scope", () => {
    const focus = new FocusManager();
    expect(focus.registerScope({ id: "main", nodeIds: [1n] }).ok).toBe(true);
    expect(
      focus.registerScope({ id: "dialog", nodeIds: [10n], modal: true, parentId: "main" }).ok,
    ).toBe(true);
    expect(
      focus.registerScope({ id: "confirm", nodeIds: [20n], modal: true, parentId: "dialog" }).ok,
    ).toBe(true);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 1n });
    expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });
    expect(focus.pushModal("confirm")).toEqual({ ok: true, value: 10n });
    expect(focus.focus(20n)).toEqual({ ok: true, value: 20n });

    expect(focus.popModal()).toEqual({ ok: true, value: 10n });
    expect(focus.state).toMatchObject({
      activeScopeId: "dialog",
      focusedNodeId: 10n,
      modalScopeIds: ["dialog"],
    });
    expect(focus.focus(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid" },
    });
    expect(focus.popModal()).toEqual({ ok: true, value: 1n });
    expect(focus.state).toMatchObject({
      activeScopeId: "main",
      focusedNodeId: 1n,
      modalScopeIds: [],
    });
  });

  it("restores an explicit modal invoker after keyboard dismissal", () => {
    const focus = new FocusManager();
    expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n] }).ok).toBe(true);
    expect(
      focus.registerScope({ id: "dialog", nodeIds: [10n], modal: true, parentId: "main" }).ok,
    ).toBe(true);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("dialog", 2n)).toEqual({ ok: true, value: 2n });

    expect(focus.handleEscape()).toMatchObject({
      ok: true,
      value: { handled: true, action: { id: "modal:dialog" } },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("replaces command bindings off to the side and rolls back invalid candidates", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "old.route",
        title: "old route",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.replace([
        {
          id: "new.route",
          title: "new route",
          source: "application",
          keyboardRoutes: [{ keys: [stroke("tab")] }],
        },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(registry.get("old.route")).toBeUndefined();
    expect(registry.get("new.route")).toMatchObject({ id: "new.route" });
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("tab")] }, context),
    ).toMatchObject({ ok: true, value: { commandId: "new.route" } });

    const before = registry.list();
    expect(
      registry.replace([
        {
          id: "new.route",
          title: "new route",
          source: "application",
          keyboardRoutes: [{ keys: [stroke("left")] }],
        },
        {
          id: "new.route",
          title: "duplicate route",
          source: "application",
          keyboardRoutes: [{ keys: [stroke("right")] }],
        },
      ]),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-invalid" } });
    expect(registry.list()).toEqual(before);
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("tab")] }, context),
    ).toMatchObject({ ok: true, value: { commandId: "new.route" } });
  });

  it("replaces target ancestry atomically while retaining listeners for stable IDs", () => {
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(2n, 1n)).ok).toBe(true);
    const received: string[] = [];
    expect(
      dispatcher.addListener(2n, "target", (event) => received.push(event.kind)),
    ).toMatchObject({ ok: true });

    expect(
      dispatcher.replaceTargets([
        pointerTarget(1n, null),
        pointerTarget(2n, 3n),
        pointerTarget(3n, null),
      ]),
    ).toEqual({ ok: true, value: true });
    expect(dispatcher.dispatch(2n, { kind: "programmatic", commandId: "route" })).toMatchObject({
      ok: true,
      value: { path: [2n, 3n] },
    });
    expect(received).toEqual(["programmatic"]);

    expect(dispatcher.replaceTargets([pointerTarget(1n, 2n), pointerTarget(2n, 1n)])).toMatchObject(
      { ok: false, error: { code: "interaction-target-invalid" } },
    );
    expect(dispatcher.dispatch(2n, { kind: "programmatic", commandId: "route" })).toMatchObject({
      ok: true,
      value: { path: [2n, 3n] },
    });
    expect(received).toEqual(["programmatic", "programmatic"]);
  });

  it("reconciles focus scopes while preserving focus and modal invokers", () => {
    const focus = new FocusManager();
    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n, 2n] },
        { id: "dialog", nodeIds: [10n, 11n], modal: true, parentId: "root", invokerId: 2n },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.select(1n, true)).toEqual({ ok: true, value: [1n] });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 2n });
    expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });

    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n, 2n, 3n] },
        { id: "dialog", nodeIds: [10n, 12n], modal: true, parentId: "root", invokerId: 2n },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(focus.state).toMatchObject({
      focusedNodeId: 10n,
      selectedNodeIds: [1n],
      activeScopeId: "dialog",
      modalScopeIds: ["dialog"],
    });

    const beforeState = focus.state;
    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n, 2n, 3n] },
        { id: "dialog", nodeIds: [10n, 12n], modal: true, parentId: "missing" },
      ]),
    ).toMatchObject({ ok: false, error: { code: "interaction-focus-invalid" } });
    expect(focus.state).toEqual(beforeState);

    expect(focus.replaceScopes([{ id: "root", nodeIds: [1n, 2n, 3n] }])).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state).toMatchObject({
      focusedNodeId: 2n,
      selectedNodeIds: [1n],
      activeScopeId: "root",
      modalScopeIds: [],
    });
    expect(focus.replaceScopes([{ id: "root", nodeIds: [1n, 4n, 3n] }])).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(4n);
  });
});
