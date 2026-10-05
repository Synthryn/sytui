import { describe, expect, it } from "vitest";
import {
  EventDispatcher,
  type InteractionError,
  type InteractionEventPhase,
} from "../src/index.ts";
import { admitInteractionInput } from "../src/interaction-admission-private.ts";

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
