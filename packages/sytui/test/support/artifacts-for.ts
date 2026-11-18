import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
} from "../../src/host/index.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { isSemanticRole, type SemanticRole } from "../../src/spec/index.ts";
import type { NativeNode as UIElement } from "./native-jsx/jsx-runtime.ts";

const COLUMNS = 20;

interface Node {
  readonly id: bigint;
  readonly parentId: bigint | null;
  readonly element: UIElement;
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function semanticsOf(element: UIElement): { readonly name: string; readonly role: SemanticRole } {
  const { name, role } = record(element.props.semantics);
  return {
    name: typeof name === "string" ? name : "",
    role:
      typeof role === "string" && isSemanticRole(role)
        ? role
        : element.kind === "input"
          ? "textbox"
          : "group",
  };
}

function isFocusable(element: UIElement): boolean {
  return record(record(element.props.style).interaction).focusable === true;
}

function collect(element: UIElement, parentId: bigint | null, out: Node[]): void {
  const id = element.props.id;
  const own = typeof id === "bigint" ? id : null;
  if (own !== null) out.push({ id: own, parentId, element });
  for (const child of element.children) {
    if (typeof child === "object" && child !== null && "kind" in child) {
      collect(child, own ?? parentId, out);
    }
  }
}

/**
 * Interaction artifacts for a tree of elements with numeric ids: each identified element is
 * one full-width row, in tree order. Tests of the input-binding bridge need targets, hit
 * regions and accessibility nodes, not a rendered frame.
 */
export function artifactsFor(root: UIElement): InputInteractionArtifactSnapshot {
  const nodes: Node[] = [];
  collect(root, null, nodes);
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: nodes.map(({ id, parentId, element }) => {
      return {
        id,
        parentId,
        ...semanticsOf(element),
        state: { checked: null, disabled: false, expanded: null, selected: false },
      };
    }),
    revision: 0n,
    sessionGeneration: 0n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  const focusable = nodes.filter(({ element }) => isFocusable(element));
  return createInputInteractionArtifactSnapshot({
    accessibility: accessibility.value,
    bindings: [],
    commandTargets: [],
    focusOrder: focusable.map(({ id }) => id),
    focusScopes: [{ id: "root", nodeIds: focusable.map(({ id }) => id) }],
    hitRegions: nodes.map(({ id }, row) => ({
      targetId: id,
      ownerId: id,
      rect: { column: 0, row, width: COLUMNS, height: 1 },
      layer: "content" as const,
      paintOrder: row,
      pointerEvents: "auto" as const,
      visible: true,
    })),
    parents: nodes.map(({ id, parentId }) => ({ childId: id, parentId })),
    sceneRevision: "1",
    sessionGeneration: "0",
    targets: nodes.map(({ id, parentId }) => ({
      nodeId: id,
      parentId,
      layer: "content" as const,
      visible: true,
      pointerEvents: "auto" as const,
      focusable: focusable.some((entry) => entry.id === id),
      disabled: false,
    })),
  });
}
