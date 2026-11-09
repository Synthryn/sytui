import {
  predictedInitialFocus,
  type InputInteractionArtifactSnapshot,
  type NativeStyleStateEvidence,
} from "@sytui/host-node";
import type { DirectStyleEvidence } from "@sytui/react";
import type { DirectStyleNodes } from "./direct-events.ts";

/**
 * Publication focuses the first focusable control when nothing is focused yet; the first tree is
 * styled for it (`focus:` and `focus-within:`) so the focus move needs no second frame.
 */
function withInitialFocus(
  nodes: DirectStyleNodes,
  artifacts: InputInteractionArtifactSnapshot,
  defaultFocusTarget: bigint | null,
): DirectStyleNodes {
  if (nodes.focused !== null) return nodes;
  const predicted = predictedInitialFocus(artifacts, defaultFocusTarget);
  if (predicted === null) return nodes;
  const parents = new Map(artifacts.parents.map((entry) => [entry.childId, entry.parentId]));
  const focusWithin: bigint[] = [];
  const seen = new Set<bigint>();
  for (
    let at: bigint | null = predicted;
    at !== null && !seen.has(at);
    at = parents.get(at) ?? null
  ) {
    seen.add(at);
    focusWithin.push(at);
  }
  return { ...nodes, focused: predicted, focusWithin };
}

/** The attribute and marker evidence of one node, in the host's transport shape. */
function markers(evidence: DirectStyleEvidence): Partial<NativeStyleStateEvidence> {
  return {
    ...(evidence.aria.length === 0 ? {} : { aria: evidence.aria }),
    ...(evidence.data.length === 0 ? {} : { dataStates: evidence.data }),
    ...(evidence.groups.length === 0 ? {} : { groups: evidence.groups }),
    ...(evidence.peers.length === 0 ? {} : { peers: evidence.peers }),
    ...(evidence.checked === undefined ? {} : { checked: evidence.checked }),
    ...(evidence.expanded === undefined ? {} : { expanded: evidence.expanded }),
    ...(evidence.disabled === true ? { disabled: true } : {}),
    ...(evidence.container === null ? {} : { container: evidence.container }),
  };
}

/**
 * Class-variant evidence for direct nodes: the Rust style runtime resolves `focus:`, `hover:`,
 * `active:`, `selected:`, `disabled:`, `aria-*:`, `data-*:`, `group-*:`, `peer-*:` and `@container`
 * conditions from it. Only set states are sent; a node with attributes or markers but no
 * interaction target still gets its entry.
 */
/** `aria-checked`/`aria-expanded` of "true" also drive the `checked`/`expanded` states. */
function ariaTrue(evidence: DirectStyleEvidence | undefined, key: string): boolean {
  return evidence?.aria.some((entry) => entry.key === key && entry.value === "true") === true;
}

export function directStyleStates(
  bindings: readonly {
    readonly publicNode: string;
    readonly nativeNode: string;
    readonly generation: string;
  }[],
  artifacts: InputInteractionArtifactSnapshot,
  styleNodes: DirectStyleNodes,
  evidence: ReadonlyMap<bigint, DirectStyleEvidence>,
  generationOf: (node: bigint) => bigint,
  defaultFocusTarget: bigint | null,
): readonly NativeStyleStateEvidence[] {
  const nodes = withInitialFocus(styleNodes, artifacts, defaultFocusTarget);
  const focused = nodes.focused?.toString(10) ?? null;
  const hovered = nodes.hovered?.toString(10);
  const active = nodes.active?.toString(10);
  const state = new Map(artifacts.accessibility.nodes.map((node) => [node.id, node.state]));
  const bound = new Set(bindings.map((binding) => binding.nativeNode));
  const states: NativeStyleStateEvidence[] = bindings.map((binding) => {
    const flags = state.get(binding.publicNode);
    const markered = evidence.get(BigInt(binding.nativeNode));
    const within = nodes.focusWithin?.includes(BigInt(binding.nativeNode)) ?? false;
    return {
      node: binding.nativeNode,
      generation: binding.generation,
      focus: binding.nativeNode === focused,
      focusVisible: binding.nativeNode === focused && nodes.focusVisible === true,
      focusWithin: within,
      ...(binding.publicNode === hovered ? { hover: true } : {}),
      ...(binding.publicNode === active ? { active: true } : {}),
      ...(flags?.selected === true ? { selected: true } : {}),
      ...(flags?.disabled === true ? { disabled: true } : {}),
      ...(flags?.checked === true || ariaTrue(markered, "checked") ? { checked: true } : {}),
      ...(flags?.expanded === true || ariaTrue(markered, "expanded") ? { expanded: true } : {}),
      ...(markered === undefined ? {} : markers(markered)),
    };
  });
  for (const [node, markered] of evidence) {
    const id = node.toString(10);
    if (!bound.has(id)) {
      states.push({
        node: id,
        generation: generationOf(node).toString(10),
        focusWithin: nodes.focusWithin?.includes(node) ?? false,
        ...markers(markered),
      });
    }
  }
  const present = new Set(states.map((entry) => entry.node));
  for (const node of nodes.focusWithin ?? []) {
    const id = node.toString(10);
    if (!present.has(id)) {
      states.push({ node: id, generation: generationOf(node).toString(10), focusWithin: true });
    }
  }
  return Object.freeze(states);
}
