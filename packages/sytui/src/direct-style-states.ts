import type { InputInteractionArtifactSnapshot, NativeStyleStateEvidence } from "@sytui/host-node";

/**
 * Class-variant evidence for direct nodes: the Rust style runtime resolves `focus:`, `hover:`,
 * `active:`, `selected:` and `disabled:` classes from it, as it does for the lowered path.
 * Only set states are sent.
 */
export function directStyleStates(
  bindings: readonly {
    readonly publicNode: string;
    readonly nativeNode: string;
    readonly generation: string;
  }[],
  artifacts: InputInteractionArtifactSnapshot,
  nodes: Readonly<{ hovered: bigint | null; active: bigint | null }>,
): readonly NativeStyleStateEvidence[] {
  const focused = artifacts.accessibility.focusedNodeId;
  const hovered = nodes.hovered?.toString(10);
  const active = nodes.active?.toString(10);
  const state = new Map(artifacts.accessibility.nodes.map((node) => [node.id, node.state]));
  return Object.freeze(
    bindings.map((binding) => {
      const flags = state.get(binding.publicNode);
      return {
        node: binding.nativeNode,
        generation: binding.generation,
        focus: binding.publicNode === focused,
        ...(binding.publicNode === hovered ? { hover: true } : {}),
        ...(binding.publicNode === active ? { active: true } : {}),
        ...(flags?.selected === true ? { selected: true } : {}),
        ...(flags?.disabled === true ? { disabled: true } : {}),
      };
    }),
  );
}
