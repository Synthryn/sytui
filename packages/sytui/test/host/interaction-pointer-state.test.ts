import { describe, expect, it } from "vitest";

import { EventDispatcher, type InteractionTarget } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { type PointerOutcome } from "../../src/core/interaction-pointer.ts";
import {
  isPointerTargetAllowed,
  type PointerAuthorizationScopes,
} from "../../src/host/interaction-pointer-authorization.ts";
import {
  hasActivePointerForRoute,
  nextActivePointerState,
  type ActivePointerState,
} from "../../src/host/interaction-pointer-state.ts";
import type { InputMouseEvent } from "../../src/host/input-types.ts";

function target(
  nodeId: bigint,
  parentId: bigint | null = null,
  overrides: Partial<InteractionTarget> = {},
): InteractionTarget {
  return {
    nodeId,
    parentId,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: false,
    disabled: false,
    ...overrides,
  };
}

function mouse(
  action: InputMouseEvent["action"],
  overrides: Partial<InputMouseEvent> = {},
): InputMouseEvent {
  return {
    type: "mouse",
    action,
    button: action === "press" ? "primary" : "none",
    column: 1,
    row: 2,
    delta: 0,
    modifiers: [],
    routeGeneration: "route-1",
    ...overrides,
  };
}

describe("pointer authorization and host state", () => {
  it("requires visible, enabled target and owner surfaces", () => {
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const owner = target(1n);
    const child = target(2n, owner.nodeId);
    expect(dispatcher.replaceTargets([owner, child])).toMatchObject({ ok: true });
    expect(isPointerTargetAllowed(focus, dispatcher, child.nodeId, owner.nodeId)).toBe(true);
    expect(
      isPointerTargetAllowed(focus, dispatcher, child.nodeId, owner.nodeId, {
        focusScopes: [],
        targets: [owner, child],
      }),
    ).toBe(true);
    expect(
      isPointerTargetAllowed(focus, dispatcher, child.nodeId, owner.nodeId, {
        focusScopes: [],
        targets: [owner, target(2n, owner.nodeId, { disabled: true })],
      }),
    ).toBe(false);

    expect(
      dispatcher.replaceTargets([owner, target(2n, owner.nodeId, { visible: false })]),
    ).toMatchObject({ ok: true });
    expect(isPointerTargetAllowed(focus, dispatcher, 2n, 1n)).toBe(false);

    expect(
      dispatcher.replaceTargets([owner, target(2n, owner.nodeId, { pointerEvents: "none" })]),
    ).toMatchObject({ ok: true });
    expect(isPointerTargetAllowed(focus, dispatcher, 2n, 1n)).toBe(false);

    expect(
      dispatcher.replaceTargets([owner, target(2n, owner.nodeId, { disabled: true })]),
    ).toMatchObject({ ok: true });
    expect(isPointerTargetAllowed(focus, dispatcher, 2n, 1n)).toBe(false);

    expect(dispatcher.replaceTargets([target(1n, null, { disabled: true }), child])).toMatchObject({
      ok: true,
    });
    expect(isPointerTargetAllowed(focus, dispatcher, 2n, 1n)).toBe(false);
  });

  it("keeps pointer lifecycle ownership tied to route, contact, device, and button", () => {
    const active: ActivePointerState = Object.freeze({
      routeGeneration: "route-1",
      button: "primary",
      pointerId: 7,
      device: "touch",
      column: 1,
      row: 2,
      targetId: 2n,
      ownerId: 1n,
    });
    const outcome: PointerOutcome = Object.freeze({
      targetId: 2n,
      ownerId: 1n,
      activated: false,
      cancelled: false,
      captured: false,
      event: null,
    });
    expect(
      hasActivePointerForRoute(
        active,
        mouse("move", { pointerId: 7, device: "touch", button: "none" }),
      ),
    ).toBe(true);
    expect(
      hasActivePointerForRoute(
        active,
        mouse("move", { pointerId: 7, device: "mouse", button: "none" }),
      ),
    ).toBe(false);
    expect(
      hasActivePointerForRoute(
        active,
        mouse("move", { pointerId: 7, device: "touch", routeGeneration: "route-2" }),
      ),
    ).toBe(false);
    expect(
      hasActivePointerForRoute(
        active,
        mouse("move", { pointerId: 7, device: "touch", button: "secondary" }),
      ),
    ).toBe(true);
    // Only the button that began the gesture ends it.
    expect(
      hasActivePointerForRoute(
        active,
        mouse("release", { pointerId: 7, device: "touch", button: "secondary" }),
      ),
    ).toBe(false);

    expect(
      nextActivePointerState(mouse("release", { pointerId: 7, device: "touch" }), outcome, active),
    ).toBeNull();
    expect(
      nextActivePointerState(mouse("release", { pointerId: 8, device: "touch" }), outcome, active),
    ).toBe(active);
    const moved = nextActivePointerState(
      mouse("move", { pointerId: 7, device: "touch", column: 9, row: 4 }),
      outcome,
      active,
    );
    expect(moved).toMatchObject({ column: 9, row: 4, targetId: 2n, ownerId: 1n });
  });

  it("does not let stale modal scope evidence authorize a target", () => {
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const modal = target(10n, null, { layer: "modal", focusable: true });
    const child = target(11n, modal.nodeId, { layer: "modal" });
    expect(dispatcher.replaceTargets([modal, child])).toMatchObject({ ok: true });
    const scopes: PointerAuthorizationScopes = {
      focusScopes: [{ id: "missing", modal: true, nodeIds: [modal.nodeId] }],
      targets: [modal, child],
    };
    expect(
      focus.replaceScopes([{ id: "active", modal: true, nodeIds: [modal.nodeId] }]),
    ).toMatchObject({ ok: true });
    expect(focus.pushModal("active")).toMatchObject({ ok: true });
    expect(isPointerTargetAllowed(focus, dispatcher, child.nodeId, modal.nodeId, scopes)).toBe(
      false,
    );
  });
});
