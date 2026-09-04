import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type FocusScopeDefinition,
  type InteractionTarget,
} from "@sytui/core";
import { InputInteractionHost } from "../src/index.ts";

function target(nodeId: bigint, overrides: Partial<InteractionTarget> = {}): InteractionTarget {
  return {
    nodeId,
    parentId: null,
    layer: "content",
    visible: true,
    pointerEvents: "none",
    focusable: true,
    disabled: false,
    ...overrides,
  };
}

function fixture(
  targets: readonly InteractionTarget[],
  scopes: readonly FocusScopeDefinition[],
): {
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly host: InputInteractionHost;
} {
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  expect(dispatcher.replaceTargets(targets)).toEqual({ ok: true, value: true });
  expect(focus.replaceScopes(scopes)).toEqual({ ok: true, value: true });
  return {
    dispatcher,
    focus,
    host: new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher,
      focus,
      hitTester: new HitTester(),
    }),
  };
}

describe("SyTUI host focus conformance", () => {
  it("advances through the shared visible focus order after removal and disablement", () => {
    const { dispatcher, focus, host } = fixture(
      [target(1n), target(2n), target(3n)],
      [{ id: "root", nodeIds: [1n, 2n, 3n] }],
    );
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(
      host.dispatch({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(focus.state.focusedNodeId).toBe(2n);

    expect(dispatcher.replaceTargets([target(1n), target(3n)])).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.replaceScopes([{ id: "root", nodeIds: [1n, 3n] }])).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(
      host.dispatch({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(focus.state.focusedNodeId).toBe(3n);

    expect(dispatcher.replaceTargets([target(1n), target(3n, { disabled: true })])).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.replaceScopes([{ id: "root", nodeIds: [1n] }])).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state.focusedNodeId).toBe(1n);
    expect(
      host.dispatch({ type: "key", key: "Tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(focus.state.focusedNodeId).toBe(1n);
  });

  it("restores the invoker through keyboard dismissal without escaping a modal trap", () => {
    const { focus, host } = fixture(
      [target(1n), target(2n), target(10n), target(11n)],
      [
        { id: "root", nodeIds: [1n, 2n] },
        { id: "dialog", nodeIds: [10n, 11n], modal: true, parentId: "root", invokerId: 2n },
      ],
    );
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 2n });
    expect(focus.focus(11n)).toEqual({ ok: true, value: 11n });
    expect(
      host.dispatch({ type: "key", key: "Escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { handled: true, command: null },
    });
    expect(focus.state).toMatchObject({
      activeScopeId: "root",
      focusedNodeId: 2n,
      modalScopeIds: [],
    });
  });

  it("rejects host focus evidence for hidden or disabled targets without mutating focus", () => {
    const { dispatcher, focus, host } = fixture([target(1n)], [{ id: "root", nodeIds: [1n] }]);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });

    expect(dispatcher.replaceTargets([target(1n, { visible: false })])).toEqual({
      ok: true,
      value: true,
    });
    expect(host.focusNode(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid", operation: "interaction.focus.set" },
    });
    expect(focus.state.focusedNodeId).toBe(1n);

    expect(dispatcher.replaceTargets([target(1n, { disabled: true })])).toEqual({
      ok: true,
      value: true,
    });
    expect(host.focusNode(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid", operation: "interaction.focus.set" },
    });
    expect(focus.state.focusedNodeId).toBe(1n);
  });
});
