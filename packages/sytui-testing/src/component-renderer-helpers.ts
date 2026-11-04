import {
  EVENTS_REVISION,
  type SemanticEvent,
  type SemanticNodeProjection,
  type SemanticSnapshot,
  type SceneSnapshot,
} from "@sytui/spec";
import type { UIElement } from "@sytui/jsx";
import type { StyleLayoutApproximationEvidence } from "@sytui/core";

import type {
  ComponentTestInput,
  ComponentTestNativeOutput,
  ComponentTestSource,
  ComponentTestOutput,
  NativeRenderedComponent,
} from "./component-renderer-types.ts";

export function outputFor(
  rendered: NativeRenderedComponent,
  trace: readonly SemanticEvent[],
  focusedNodeId: bigint | null,
  native: ComponentTestNativeOutput,
  accessibility = rendered.result.accessibility,
  styleLayoutApproximations: ReadonlyMap<
    string,
    readonly StyleLayoutApproximationEvidence[]
  > = new Map(),
): ComponentTestOutput {
  const semantic = semanticFor(rendered.scene, trace, focusedNodeId);
  const result =
    accessibility === rendered.result.accessibility
      ? rendered.result
      : Object.freeze({ ...rendered.result, accessibility });
  return Object.freeze({
    accessibility,
    cellFrame: rendered.cellFrame,
    frame: rendered.cellFrame,
    interaction: rendered.interaction,
    native,
    rendered: result,
    scene: rendered.scene,
    semantic,
    semanticSnapshot: semantic,
    styleLayoutApproximations,
  });
}

export function semanticFor(
  scene: SceneSnapshot,
  trace: readonly SemanticEvent[],
  focusedNodeId: bigint | null,
): SemanticSnapshot {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) for (const child of node.children) parents.set(child, node.id);
  const nodes: SemanticNodeProjection[] = [];
  for (const node of scene.nodes) {
    if (node.semantics === null) continue;
    nodes.push(
      Object.freeze({
        actionIds: Object.freeze(node.bindings.map((binding) => binding.actionId)),
        id: node.id,
        parentId: semanticParent(node.id, parents, scene),
        semantics: node.semantics,
      }),
    );
  }
  return Object.freeze({
    focusedNodeId: focusedNodeId === null ? null : focusedNodeId.toString(10),
    nodes: Object.freeze(nodes),
    revision: scene.revision,
    selectedNodeIds: Object.freeze([]),
    sessionGeneration: scene.sessionGeneration,
    spec: Object.freeze({ contractId: "events" as const, revision: EVENTS_REVISION }),
    trace: Object.freeze([...trace]),
  });
}

function semanticParent(
  nodeId: string,
  parents: ReadonlyMap<string, string>,
  scene: SceneSnapshot,
): string | null {
  const semanticIds = new Set<string>(
    scene.nodes.filter((node) => node.semantics !== null).map((node) => node.id),
  );
  let parent = parents.get(nodeId);
  while (parent !== undefined) {
    if (semanticIds.has(parent)) return parent;
    parent = parents.get(parent);
  }
  return null;
}

export function elementFromInput<State>(
  input: ComponentTestInput<State>,
  props: Readonly<Record<string, unknown>> | undefined,
): UIElement {
  if (typeof input === "function") return input(props ?? {});
  if (isTestSource(input)) throw new Error("a component root or test source is required");
  return input;
}

export function isTestSource<State>(
  input: ComponentTestInput<State>,
): input is ComponentTestSource<State> {
  return typeof input === "object" && input !== null && "getSnapshot" in input && "render" in input;
}
