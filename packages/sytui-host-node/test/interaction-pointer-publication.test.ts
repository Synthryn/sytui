import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  createAccessibilitySnapshot,
  EventDispatcher,
  FocusManager,
  HitTester,
  type HitRegion,
  type InteractionTarget,
} from "@sytui/core";
import {
  InputInteractionHost,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionCommandHandler,
  type InputMouseEvent,
} from "../src/index.ts";

const target = (nodeId: bigint, overrides: Partial<InteractionTarget> = {}): InteractionTarget => ({
  nodeId,
  parentId: null,
  layer: "content",
  visible: true,
  pointerEvents: "auto",
  focusable: true,
  disabled: false,
  ...overrides,
});

const region = (targetId: bigint, overrides: Partial<HitRegion> = {}): HitRegion => ({
  targetId,
  ownerId: targetId,
  rect: { column: 0, row: 0, width: 4, height: 2 },
  layer: "content",
  paintOrder: 0,
  visible: true,
  pointerEvents: "auto",
  ...overrides,
});

function artifacts(
  targets: readonly InteractionTarget[] = [target(1n)],
  hitRegions: readonly HitRegion[] = [region(1n)],
  focusScopes: InputInteractionArtifactSnapshot["focusScopes"] = [{ id: "root", nodeIds: [1n] }],
  bindings: InputInteractionArtifactSnapshot["bindings"] = [
    {
      id: "drag",
      title: "drag",
      source: "focused-component",
      targetId: 1n,
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    },
  ],
): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    accessibility: accessibility.value,
    bindings,
    focusOrder: targets
      .filter((candidate) => candidate.nodeId === 1n)
      .map((candidate) => candidate.nodeId),
    focusScopes,
    hitRegions,
    parents: targets.map((candidate) => ({
      childId: candidate.nodeId,
      parentId: candidate.parentId,
    })),
    sceneRevision: "1",
    sessionGeneration: "1",
    targets,
  };
}

function mouse(action: InputMouseEvent["action"]): InputMouseEvent {
  return {
    type: "mouse",
    action,
    button: action === "press" ? "primary" : "none",
    column: 1,
    row: 1,
    delta: 0,
    modifiers: [],
    routeGeneration: "0",
  };
}

function fixture(calls: Parameters<InputInteractionCommandHandler>[0][]): InputInteractionHost {
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onCommand: (invocation) => {
      calls.push(invocation);
    },
  });
  expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
  return host;
}

function startCapturedDrag(host: InputInteractionHost): void {
  expect(host.dispatch(mouse("press"))).toMatchObject({ ok: true, value: { targetId: 1n } });
  expect(host.capturePointer(1n)).toEqual({ ok: true, value: true });
}

function preparedArtifact(
  result: ReturnType<InputInteractionHost["prepareArtifacts"]>,
): InputInteractionArtifactPreparation {
  if (!result.ok) throw new Error(result.error.received[0] ?? result.error.code);
  return result.value;
}

describe("pointer capture publication invalidation", () => {
  it.each([
    [
      "full clip",
      () => ({
        hitRegions: [region(1n, { clipRect: { column: 8, row: 8, width: 1, height: 1 } })],
      }),
    ],
    ["disabled region", () => ({ hitRegions: [region(1n, { disabled: true })] })],
  ])("cancels before a %s invalidates the captured target", (_name, replacement) => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    startCapturedDrag(host);
    expect(host.replaceArtifacts(replacement())).toEqual({ ok: true, value: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
    expect(host.dispatch(mouse("release"))).toMatchObject({
      ok: true,
      value: { targetId: null, command: null },
    });
  });

  it("cancels before an overlay occludes the captured target", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    expect(host.replaceArtifacts(artifacts([target(1n), target(2n, { layer: "modal" })]))).toEqual({
      ok: true,
      value: true,
    });
    startCapturedDrag(host);
    expect(
      host.replaceArtifacts({
        hitRegions: [region(1n), region(2n, { layer: "modal", paintOrder: 1 })],
      }),
    ).toEqual({ ok: true, value: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
  });

  it("cancels before a full unmount removes the captured target", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    startCapturedDrag(host);
    expect(host.replaceArtifacts(artifacts([], [], [{ id: "root", nodeIds: [] }], []))).toEqual({
      ok: true,
      value: true,
    });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
    expect(host.dispatch(mouse("release"))).toMatchObject({
      ok: true,
      value: { targetId: null, command: null },
    });
  });

  it("cancels an uncaptured press before unmount so a remounted target accepts the next press", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    expect(host.dispatch(mouse("press"))).toMatchObject({
      ok: true,
      value: { targetId: 1n },
    });

    expect(host.replaceArtifacts(artifacts([], [], [{ id: "root", nodeIds: [] }], []))).toEqual({
      ok: true,
      value: true,
    });
    expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    expect(host.dispatch(mouse("press"))).toMatchObject({
      ok: true,
      value: { targetId: 1n },
    });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel", "press"]);
  });

  it("cancels before a modal publication makes the old target inert", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    startCapturedDrag(host);
    const modal = target(2n, { layer: "modal" });
    expect(
      host.replaceArtifacts(
        artifacts(
          [target(1n), modal],
          [region(1n), region(2n, { layer: "modal", paintOrder: 1 })],
          [
            { id: "root", nodeIds: [1n] },
            { id: "dialog", nodeIds: [2n], modal: true, parentId: "root" },
          ],
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);
  });

  it("rejects a stale unmount without cancelling a newer captured drag", () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture(calls);
    startCapturedDrag(host);

    const staleUnmount = preparedArtifact(
      host.prepareArtifacts(artifacts([], [], [{ id: "root", nodeIds: [] }], [])),
    );

    expect(
      host.replaceArtifacts(
        artifacts(
          [target(2n)],
          [region(2n)],
          [{ id: "root", nodeIds: [2n] }],
          [
            {
              id: "drag",
              title: "drag",
              source: "focused-component",
              targetId: 2n,
              pointerRoutes: [{ gesture: "drag", button: "primary" }],
            },
          ],
        ),
      ),
    ).toEqual({ ok: true, value: true });
    expect(host.dispatch(mouse("press"))).toMatchObject({
      ok: true,
      value: { targetId: 2n },
    });
    expect(host.capturePointer(2n)).toEqual({ ok: true, value: true });

    expect(host.commitArtifacts(staleUnmount)).toMatchObject({
      ok: false,
      error: { operation: "interaction.artifacts.commit" },
    });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel", "press"]);
  });
});
