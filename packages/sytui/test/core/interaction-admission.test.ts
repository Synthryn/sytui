import { describe, expect, it } from "vitest";
import { EventDispatcher, type InteractionEventPhase } from "../../src/core/interaction-events.ts";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { CompositeKeyRouter } from "../../src/core/interaction-composite.ts";
import { KeyboardRouter } from "../../src/core/interaction-keyboard.ts";
import {
  type InteractionError,
  type InteractionResult,
} from "../../src/core/interaction-shared.ts";
import {
  admitInteractionInput,
  admitCommandInput,
  resolveAdmittedKeyboardBurst,
} from "../../src/core/interaction-admission-private.ts";

const denied: InteractionError = Object.freeze({
  code: "interaction-target-invalid",
  operation: "interaction.admission",
  expected: ["current admission"],
  received: ["revoked admission"],
  remedy: "admit fresh input",
  severity: "error",
  redacted: true,
});

function listenerFixture(
  phase: InteractionEventPhase,
  onFirst?: (dispatcher: EventDispatcher) => void,
) {
  const dispatcher = new EventDispatcher();
  for (const [nodeId, parentId] of [
    [1n, null],
    [2n, 1n],
    [3n, null],
  ] as const) {
    if (
      !dispatcher.registerTarget({
        nodeId,
        parentId,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      }).ok
    )
      throw new Error("target missing");
  }
  let current = true;
  const admission = () =>
    current ? ({ ok: true, value: true } as const) : ({ ok: false, error: denied } as const);
  const input = admitInteractionInput(
    { kind: "keyboard", sequence: [{ key: "Enter" }] },
    admission,
  );
  const called: string[] = [];
  const target = phase === "target" ? 2n : 1n;
  if (
    !dispatcher.addListener(target, phase, () => {
      called.push("first");
      onFirst?.(dispatcher);
      current = false;
      admitInteractionInput(input, () => ({ ok: true, value: true }));
    }).ok
  )
    throw new Error("first listener missing");
  if (
    !dispatcher.addListener(target, phase, () => {
      called.push("stale-second");
    }).ok
  )
    throw new Error("second listener missing");
  return { dispatcher, input, called };
}

function nestedDispatchFixture(phase: InteractionEventPhase, deniedAdmission: boolean) {
  const dispatcher = new EventDispatcher();
  for (const [nodeId, parentId] of [
    [1n, null],
    [2n, 1n],
    [3n, null],
  ] as const) {
    expect(
      dispatcher.registerTarget({
        nodeId,
        parentId,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      }).ok,
    ).toBe(true);
  }
  const called: string[] = [];
  const nested: ReturnType<EventDispatcher["dispatch"]>[] = [];
  const inner = admitInteractionInput(
    { kind: "keyboard", sequence: [{ key: "i" }] },
    deniedAdmission ? () => ({ ok: false, error: denied }) : undefined,
  );
  const outer = admitInteractionInput({ kind: "keyboard", sequence: [{ key: "o" }] }, () => ({
    ok: true,
    value: true,
  }));
  expect(
    dispatcher.addListener(3n, "target", () => {
      called.push("inner");
      throw new Error("inner listener rejected");
    }).ok,
  ).toBe(true);
  const target = phase === "target" ? 2n : 1n;
  expect(
    dispatcher.addListener(target, phase, () => {
      called.push("outer-first");
      nested.push(dispatcher.dispatch(3n, inner));
    }).ok,
  ).toBe(true);
  expect(
    dispatcher.addListener(target, phase, () => {
      called.push("outer-second");
    }).ok,
  ).toBe(true);
  return { dispatcher, called, nested, outer };
}

describe("private input admission", () => {
  it.each(["capture", "target", "bubble"] as const)(
    "checks immutable admission before each %s listener",
    (phase) => {
      const fixture = listenerFixture(phase);
      const result = fixture.dispatcher.dispatch(2n, fixture.input);
      expect(fixture.called).toEqual(["first"]);
      expect(result).toEqual({ ok: false, error: denied });
    },
  );

  it("keeps nested dispatch admission separate from the outer input", () => {
    const inner: string[] = [];
    const nested: boolean[] = [];
    const fixture = listenerFixture("target", (dispatcher) => {
      nested.push(dispatcher.dispatch(3n, { kind: "keyboard", sequence: [{ key: "a" }] }).ok);
    });
    expect(
      fixture.dispatcher.addListener(3n, "target", () => {
        inner.push("inner");
      }).ok,
    ).toBe(true);
    expect(fixture.dispatcher.dispatch(2n, fixture.input)).toEqual({ ok: false, error: denied });
    expect(fixture.called).toEqual(["first"]);
    expect(inner).toEqual(["inner"]);
    expect(nested).toEqual([true]);
  });

  it.each(["capture", "target", "bubble"] as const)(
    "isolates a denied inner dispatch from authorized %s listeners",
    (phase) => {
      const fixture = nestedDispatchFixture(phase, true);
      const result = fixture.dispatcher.dispatch(2n, fixture.outer);
      expect(fixture.nested).toEqual([{ ok: false, error: denied }]);
      expect(fixture.called).toEqual(["outer-first", "outer-second"]);
      expect(result.ok).toBe(true);
    },
  );

  it.each(["capture", "target", "bubble"] as const)(
    "isolates a throwing inner dispatch from authorized %s listeners",
    (phase) => {
      const fixture = nestedDispatchFixture(phase, false);
      const result = fixture.dispatcher.dispatch(2n, fixture.outer);
      expect(fixture.nested).toMatchObject([
        { ok: false, error: { code: "interaction-event-failed" } },
      ]);
      expect(fixture.called).toEqual(["outer-first", "inner", "outer-second"]);
      expect(result.ok).toBe(true);
    },
  );
});

function predicateAuthority() {
  const state = { current: true };
  return {
    state,
    validate: (): InteractionResult<boolean> =>
      state.current ? { ok: true, value: true } : { ok: false, error: denied },
  };
}

function admissionError(result: InteractionResult<unknown>): InteractionError {
  if (result.ok) throw new Error("expected admission failure");
  return result.error;
}

function burstPredicate(
  called: string[],
  state: { current: boolean },
  behavior: "false" | "true" | "throw",
): () => boolean {
  return () => {
    called.push("first");
    state.current = false;
    if (behavior === "throw") throw new Error("unavailable probe");
    return behavior === "true";
  };
}

describe("captured predicate effect authority", () => {
  it.each([false, true])(
    "stops routing after an exact predicate revokes and returns %s",
    (matches) => {
      const commands = new CommandRegistry();
      const dispatcher = new EventDispatcher();
      const composite = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
      const keyboard = new KeyboardRouter(commands, dispatcher, composite);
      const { state, validate } = predicateAuthority();
      const called: string[] = [];
      const input = admitInteractionInput({ kind: "keyboard", sequence: [{ key: "a" }] }, validate);
      expect(
        commands.register({
          id: "exact",
          title: "exact",
          source: "application",
          keyboardRoutes: [{ keys: [{ key: "a" }] }],
          contextPredicate: () => {
            called.push("exact");
            state.current = false;
            admitInteractionInput(input, () => ({ ok: true, value: true }));
            return matches;
          },
        }).ok,
      ).toBe(true);
      expect(
        commands.register({
          id: "prefix",
          title: "prefix",
          source: "application",
          keyboardRoutes: [{ keys: [{ key: "a" }, { key: "b" }] }],
          contextPredicate: () => {
            called.push("prefix");
            return true;
          },
        }).ok,
      ).toBe(true);
      const result = keyboard.dispatch(input, {
        focusedNodeId: null,
        modalScopeId: null,
        selectedNodeIds: [],
        inputRoute: "keyboard",
      });
      expect(called).toEqual(["exact"]);
      expect(result).toEqual({ ok: false, error: denied });
      expect(composite.pending).toEqual([]);
    },
  );

  it("does not retry or change a pending sequence after predicate revocation", () => {
    const commands = new CommandRegistry();
    const composite = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const keyboard = new KeyboardRouter(commands, new EventDispatcher(), composite);
    const { state, validate } = predicateAuthority();
    let revoke = false;
    const called: string[] = [];
    expect(
      commands.register({
        id: "pending",
        title: "pending",
        source: "application",
        keyboardRoutes: [{ keys: [{ key: "a" }, { key: "c" }] }],
        contextPredicate: () => {
          called.push("pending");
          state.current = !revoke;
          return !revoke;
        },
      }).ok,
    ).toBe(true);
    expect(
      commands.register({
        id: "retry",
        title: "retry",
        source: "application",
        keyboardRoutes: [{ keys: [{ key: "c" }, { key: "d" }] }],
        contextPredicate: () => {
          called.push("retry");
          return true;
        },
      }).ok,
    ).toBe(true);
    const context = {
      focusedNodeId: null,
      modalScopeId: null,
      selectedNodeIds: [],
      inputRoute: "keyboard" as const,
    };
    expect(keyboard.dispatch({ kind: "keyboard", sequence: [{ key: "a" }] }, context).ok).toBe(
      true,
    );
    called.length = 0;
    revoke = true;
    const result = keyboard.dispatch(
      admitInteractionInput({ kind: "keyboard", sequence: [{ key: "c" }] }, validate),
      context,
    );
    expect(called).toEqual(["pending"]);
    expect(result).toEqual({ ok: false, error: denied });
    expect(composite.pending).toEqual([{ key: "a", modifiers: [] }]);
  });
});

describe("private command and burst admission", () => {
  const context = {
    focusedNodeId: null,
    modalScopeId: null,
    selectedNodeIds: [],
    inputRoute: "pointer" as const,
  };

  it.each([
    { matches: false, expected: ["first", "second"] },
    { matches: true, expected: ["first"] },
  ])("fences pointer predicates after revocation returning $matches", ({ matches, expected }) => {
    const commands = new CommandRegistry();
    const called: string[] = [];
    const { state, validate } = predicateAuthority();
    const input = admitCommandInput(
      { kind: "pointer", gesture: "activate", button: "primary" },
      validate,
    );
    expect(
      commands.register({
        id: "first",
        title: "first",
        source: "application",
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
        contextPredicate: () => {
          called.push("first");
          state.current = false;
          admitCommandInput(input, () => ({ ok: true, value: true }));
          return matches;
        },
      }).ok,
    ).toBe(true);
    expect(
      commands.register({
        id: "second",
        title: "second",
        source: "library",
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
        contextPredicate: () => {
          called.push("second");
          return true;
        },
      }).ok,
    ).toBe(true);
    const result = commands.dispatch(input, context);
    expect(called).toEqual(["first"]);
    expect(result).toEqual({ ok: false, error: denied });
    expect(admissionError(result)).toBe(denied);
    called.length = 0;
    expect(
      commands.dispatch({ kind: "pointer", gesture: "activate", button: "primary" }, context).ok,
    ).toBe(true);
    expect(called).toEqual(expected);
    expect(
      commands.dispatch(
        { kind: "programmatic", commandId: "second" },
        {
          ...context,
          inputRoute: "programmatic",
        },
      ).ok,
    ).toBe(true);
  });

  it.each([
    { behavior: "false" as const, expected: ["first", "second"] },
    { behavior: "true" as const, expected: ["first"] },
    { behavior: "throw" as const, expected: ["first", "second"] },
  ])("fences burst predicates after revocation with $behavior", ({ behavior, expected }) => {
    const commands = new CommandRegistry();
    const keyboard = new KeyboardRouter(
      commands,
      new EventDispatcher(),
      new CompositeKeyRouter({ now: () => 0 }),
    );
    const called: string[] = [];
    const { state, validate } = predicateAuthority();
    expect(
      commands.register({
        id: "a.first",
        title: "first",
        source: "application",
        keyboardRoutes: [{ keys: [{ key: "a" }, { key: "b" }] }],
        contextPredicate: burstPredicate(called, state, behavior),
      }).ok,
    ).toBe(true);
    expect(
      commands.register({
        id: "b.second",
        title: "second",
        source: "library",
        keyboardRoutes: [{ keys: [{ key: "a" }, { key: "b" }, { key: "c" }] }],
        contextPredicate: () => {
          called.push("second");
          return true;
        },
      }).ok,
    ).toBe(true);
    const sequence = [{ key: "a" }, { key: "b" }];
    const result = resolveAdmittedKeyboardBurst(keyboard, sequence, context, validate);
    expect(called).toEqual(["first"]);
    expect(result).toEqual({ ok: false, error: denied });
    called.length = 0;
    expect(keyboard.canConsumePrintableBurst(sequence, context)).toBe(true);
    expect(called).toEqual(expected);
  });

  it("keeps a nested standalone keyboard dispatch independent of revoked outer predicates", () => {
    const commands = new CommandRegistry();
    const keyboard = new KeyboardRouter(commands, new EventDispatcher());
    const called: string[] = [];
    const { state, validate } = predicateAuthority();
    expect(
      commands.register({
        id: "inner",
        title: "inner",
        source: "application",
        keyboardRoutes: [{ keys: [{ key: "b" }] }],
        contextPredicate: () => {
          called.push("inner");
          return true;
        },
      }).ok,
    ).toBe(true);
    expect(
      commands.register({
        id: "outer",
        title: "outer",
        source: "application",
        keyboardRoutes: [{ keys: [{ key: "a" }] }],
        contextPredicate: () => {
          called.push("outer");
          state.current = false;
          expect(
            keyboard.dispatch({ kind: "keyboard", sequence: [{ key: "b" }] }, context).ok,
          ).toBe(true);
          return true;
        },
      }).ok,
    ).toBe(true);
    expect(
      keyboard.dispatch(
        admitInteractionInput({ kind: "keyboard", sequence: [{ key: "a" }] }, validate),
        context,
      ),
    ).toEqual({ ok: false, error: denied });
    expect(called).toEqual(["outer", "inner"]);
  });

  it("stops ancestor escape resolution after the first predicate revokes", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    for (const [nodeId, parentId] of [
      [2n, 1n],
      [1n, 3n],
      [3n, null],
    ] as const) {
      expect(
        dispatcher.registerTarget({
          nodeId,
          parentId,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        }).ok,
      ).toBe(true);
    }
    const { state, validate } = predicateAuthority();
    const called: bigint[] = [];
    for (const targetId of [1n, 3n]) {
      expect(
        commands.register({
          id: targetId.toString(),
          title: "escape",
          source: "ancestor",
          targetId,
          keyboardRoutes: [{ keys: [{ key: "escape" }] }],
          contextPredicate: () => {
            called.push(targetId);
            state.current = false;
            return false;
          },
        }).ok,
      ).toBe(true);
    }
    const keyboard = new KeyboardRouter(commands, dispatcher);
    const result = keyboard.dispatch(
      admitInteractionInput({ kind: "keyboard", sequence: [{ key: "escape" }] }, validate),
      { ...context, focusedNodeId: 2n },
    );
    expect(called).toEqual([1n]);
    expect(result).toEqual({ ok: false, error: denied });
  });
});
