import { expect } from "vitest";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { type CommandDefinition } from "../../src/core/interaction-shared.ts";
import {
  createTerminalApp,
  type InputInteractionHost,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type TerminalAppRenderContext,
  type TerminalAppRenderResult,
  type TerminalAppRenderOutput,
} from "../../src/host/index.ts";
import { frame } from "./frame-fixture.ts";
import { fixture, resource, type AppFixture } from "./app-fixture.ts";

export function consumeDelay(queue: Promise<void>[]): Promise<void> {
  const next = queue.shift();
  return next === undefined ? Promise.resolve() : next;
}

export function expectCombinedFailure(
  failure: unknown,
  primary: Readonly<Record<string, unknown>>,
  cleanup: unknown,
): void {
  expect(failure).toBeInstanceOf(AggregateError);
  if (!(failure instanceof AggregateError)) throw new Error("expected combined lifecycle failure");
  expect(failure.errors[0]).toMatchObject(primary);
  expect(failure.errors).toContain(cleanup);
}

export function requireAggregateFailure(value: unknown, message: string): AggregateError {
  if (value instanceof AggregateError) return value;
  throw new Error(message);
}

export function renderRefreshFailureAfterStateChange(
  root: string,
  context: TerminalAppRenderContext,
  failed: boolean,
): TerminalAppRenderResult {
  if (failed && context.reason === "refresh") throw new Error("refresh render failed");
  return frame("1", root.padEnd(4));
}

export function interactionArtifacts(
  column: number,
  revision: bigint,
): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    sessionGeneration: 1n,
    revision,
    focusedNodeId: null,
    nodes: [],
    fullResync: true,
  });
  if (!accessibility.ok)
    throw new Error(`unexpected accessibility error: ${accessibility.error.code}`);
  return {
    accessibility: accessibility.value,
    bindings: [],
    focusOrder: [2n],
    focusScopes: [{ id: "root", nodeIds: [2n] }],
    hitRegions: [
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: Number(revision),
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [{ childId: 2n, parentId: null }],
    sceneRevision: revision.toString(10),
    sessionGeneration: "1",
    targets: [
      {
        nodeId: 2n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  };
}

export function withSessionGeneration(
  artifacts: InputInteractionArtifactSnapshot,
  sessionGeneration: string,
): InputInteractionArtifactSnapshot {
  return {
    ...artifacts,
    accessibility: { ...artifacts.accessibility, sessionGeneration },
    sessionGeneration,
  };
}

export function buttonBinding(): CommandDefinition {
  return {
    id: "button.activate",
    title: "activate button",
    source: "focused-component",
    targetId: 2n,
    keyboardRoutes: [{ keys: [{ key: "enter" }] }],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  };
}

export function childBinding(): CommandDefinition {
  return {
    id: "child.activate",
    title: "activate child",
    source: "focused-component",
    targetId: 3n,
    keyboardRoutes: [{ keys: [{ key: "space" }] }],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  };
}

export function legacyBinding(): CommandDefinition {
  return {
    id: "legacy.activate",
    title: "activate legacy",
    source: "focused-component",
    targetId: 4n,
    keyboardRoutes: [{ keys: [{ key: "delete" }] }],
  };
}

export function artifactA(column: number, revision: bigint): InputInteractionArtifactSnapshot {
  const base = interactionArtifacts(column, revision);
  return {
    ...base,
    bindings: [buttonBinding(), legacyBinding()],
    focusOrder: [2n, 4n],
    focusScopes: [{ id: "root", nodeIds: [2n, 4n] }],
    hitRegions: [
      ...base.hitRegions,
      {
        targetId: 4n,
        ownerId: 4n,
        rect: { column: 14, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [...base.parents, { childId: 4n, parentId: null }],
    targets: [
      ...base.targets,
      {
        nodeId: 4n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  };
}

export function artifactB(revision: bigint): InputInteractionArtifactSnapshot {
  const base = artifactA(2, revision);
  const target2 = base.targets.filter((target) => target.nodeId === 2n);
  const parent2 = base.parents.filter((parent) => parent.childId === 2n);
  const hit2 = base.hitRegions.filter((region) => region.targetId === 2n);
  return {
    ...base,
    bindings: [buttonBinding(), childBinding()],
    focusOrder: [2n, 3n],
    focusScopes: [{ id: "root", nodeIds: [2n, 3n] }],
    hitRegions: [
      ...hit2,
      {
        targetId: 3n,
        ownerId: 3n,
        rect: { column: 8, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [...parent2, { childId: 3n, parentId: 2n }],
    targets: [
      ...target2,
      {
        nodeId: 3n,
        parentId: 2n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  };
}

export function renderSequence(
  sequence: readonly TerminalAppRenderOutput[],
  index: number,
): TerminalAppRenderOutput {
  const rendered = sequence.at(index);
  if (rendered === undefined) throw new Error(`missing render fixture at ${index}`);
  return rendered;
}

export function invokeRender(
  sequence: readonly (() => TerminalAppRenderResult | Promise<TerminalAppRenderResult>)[],
  index: number,
): TerminalAppRenderResult | Promise<TerminalAppRenderResult> {
  const render = sequence.at(index);
  if (render === undefined) throw new Error(`missing render fixture at ${index}`);
  return render();
}

export function preparedArtifact(
  result: ReturnType<InputInteractionHost["prepareArtifacts"]>,
): InputInteractionArtifactPreparation {
  if (!result.ok) throw new Error(result.error.received[0] ?? result.error.code);
  return result.value;
}

export function duplicateTargetArtifact(
  artifacts: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  const first = artifacts.targets.at(0);
  if (first === undefined) throw new Error("invalid fixture has no target");
  return { ...artifacts, targets: [...artifacts.targets, first] };
}

export function failSecondWrite(writeNumber: number): Promise<void> {
  return writeNumber === 2 ? Promise.reject(new Error("write failed")) : Promise.resolve();
}

export function delaySecondWrite(writeNumber: number, gate: Promise<void>): Promise<void> {
  return writeNumber === 2 ? gate : Promise.resolve();
}

export function refreshFailureRender(renderNumber: number): TerminalAppRenderResult {
  if (renderNumber === 2) throw new Error("refresh render failed");
  return frame(String(renderNumber), `${renderNumber}   `);
}

export function heldRunFixture(
  kind: "command" | "renderer",
  started: () => void,
  release: Promise<void>,
): AppFixture {
  const state = fixture({
    reads: [{ outcome: "input", input: "\r" }],
    onCommandAsync: () => {
      started();
      return release;
    },
  });
  if (kind === "command") return state;
  const app = createTerminalApp({
    host: state.host,
    interaction: state.interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    render: () => {
      started();
      return release.then(() => frame());
    },
  });
  return { ...state, app };
}
