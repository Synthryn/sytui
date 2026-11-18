import { describe, expect, it, vi } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { EventDispatcher, type InteractionTarget } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  type InputInteractionArtifactSnapshot,
  type InputMouseEvent,
} from "../../src/host/index.ts";

function target(nodeId = 1n): InteractionTarget {
  return {
    nodeId,
    parentId: null,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: true,
    disabled: false,
  };
}

function mouse(action: InputMouseEvent["action"], column: number, row: number): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action,
    button: action === "release" ? "none" : "primary",
    column,
    row,
    delta: 0,
    modifiers: Object.freeze([]),
    routeGeneration: "lifecycle",
  });
}

function artifacts(
  lifecycleTargets: InputInteractionArtifactSnapshot["lifecycleTargets"] = [],
): InputInteractionArtifactSnapshot {
  const currentTarget = target();
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return Object.freeze({
    accessibility: accessibility.value,
    bindings: [],
    focusOrder: [1n],
    focusScopes: [{ id: "root", nodeIds: [1n] }],
    hitRegions: [
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0, row: 0, width: 4, height: 1 },
        layer: "content" as const,
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto" as const,
      },
    ],
    lifecycleTargets,
    parents: [{ childId: 1n, parentId: null }],
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: [currentTarget],
  });
}

function createHost(onLifecycleInvalidate: () => void): InputInteractionHost {
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  return new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher,
    focus,
    hitTester,
    onLifecycleInvalidate,
  });
}

describe("host element lifecycle boundary", () => {
  it("dispatches focus and pointer hooks, subscribes once, and disposes stale entries", () => {
    const events: string[] = [];
    const invalidations = vi.fn<() => void>();
    const unsubscribe = vi.fn<() => void>();
    let notify: (() => void) | undefined;
    const metadata = {
      onFocus: () => events.push("focus"),
      onBlur: () => events.push("blur"),
      onPointerEnter: () => events.push("enter"),
      onPointerLeave: () => events.push("leave"),
      subscribe: (listener: () => void) => {
        notify = listener;
        return unsubscribe;
      },
      dispose: () => events.push("dispose"),
    };
    const host = createHost(invalidations);

    expect(host.replaceArtifacts(artifacts([{ nodeId: 1n, metadata }]))).toEqual({
      ok: true,
      value: true,
    });
    expect(events).toEqual(["focus"]);
    notify?.();
    expect(invalidations).toHaveBeenCalledTimes(1);

    expect(host.dispatch(mouse("move", 1, 0))).toMatchObject({ ok: true });
    expect(host.dispatch(mouse("move", 10, 0))).toMatchObject({ ok: true });
    expect(host.focusNode(null)).toEqual({ ok: true, value: null });
    expect(events).toEqual(["focus", "enter", "leave", "blur"]);

    expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    expect(events).toEqual(["focus", "enter", "leave", "blur", "dispose"]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    const eventsBeforeStaleDispatch = events.length;
    expect(host.dispatch(mouse("move", 1, 0))).toMatchObject({ ok: true });
    expect(events).toHaveLength(eventsBeforeStaleDispatch);
  });

  it("retires replaced metadata without allowing its hooks to leak", () => {
    const firstBlur = vi.fn<() => void>();
    const firstDispose = vi.fn<() => void>();
    const secondBlur = vi.fn<() => void>();
    const secondDispose = vi.fn<() => void>();
    const host = createHost(() => undefined);
    const first = { onBlur: firstBlur, dispose: firstDispose };
    const second = { onBlur: secondBlur, dispose: secondDispose };

    expect(host.replaceArtifacts(artifacts([{ nodeId: 1n, metadata: first }]))).toMatchObject({
      ok: true,
    });
    expect(host.replaceArtifacts(artifacts([{ nodeId: 1n, metadata: second }]))).toMatchObject({
      ok: true,
    });
    expect(firstDispose).toHaveBeenCalledTimes(1);
    expect(firstBlur).not.toHaveBeenCalled();
    expect(host.focusNode(null)).toMatchObject({ ok: true, value: null });
    expect(firstBlur).not.toHaveBeenCalled();
    expect(secondBlur).toHaveBeenCalledTimes(1);
    expect(host.disposeElementLifecycle()).toHaveLength(0);
    expect(secondDispose).toHaveBeenCalledTimes(1);
  });
});
