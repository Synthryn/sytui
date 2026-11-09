import type { InputInteractionArtifactSnapshot, NativeStyleStateEvidence } from "@sytui/host-node";
import type { DirectStyleEvidence } from "@sytui/react";

/** The attribute and marker evidence of one node, in the host's transport shape. */
function markers(evidence: DirectStyleEvidence): Partial<NativeStyleStateEvidence> {
  return {
    ...(evidence.aria.length === 0 ? {} : { aria: evidence.aria }),
    ...(evidence.data.length === 0 ? {} : { dataStates: evidence.data }),
    ...(evidence.groups.length === 0 ? {} : { groups: evidence.groups }),
    ...(evidence.peers.length === 0 ? {} : { peers: evidence.peers }),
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
  nodes: Readonly<{ hovered: bigint | null; active: bigint | null }>,
  evidence: ReadonlyMap<bigint, DirectStyleEvidence>,
  generationOf: (node: bigint) => bigint,
): readonly NativeStyleStateEvidence[] {
  const focused = artifacts.accessibility.focusedNodeId;
  const hovered = nodes.hovered?.toString(10);
  const active = nodes.active?.toString(10);
  const state = new Map(artifacts.accessibility.nodes.map((node) => [node.id, node.state]));
  const bound = new Set(bindings.map((binding) => binding.nativeNode));
  const states: NativeStyleStateEvidence[] = bindings.map((binding) => {
    const flags = state.get(binding.publicNode);
    const markered = evidence.get(BigInt(binding.nativeNode));
    return {
      node: binding.nativeNode,
      generation: binding.generation,
      focus: binding.publicNode === focused,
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
      states.push({ node: id, generation: generationOf(node).toString(10), ...markers(markered) });
    }
  }
  return Object.freeze(states);
}
