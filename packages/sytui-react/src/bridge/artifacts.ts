import type { SemanticArtifacts } from "@sytui/jsx";

/**
 * Rewrites every scene node id in `source` to its native node id. `native` maps a scene id
 * (decimal text) to the native handle node. A node without a native counterpart (synthetic
 * surface roots) is dropped from lists and becomes null where a single reference was held.
 */
export function remapArtifacts(
  source: SemanticArtifacts,
  native: ReadonlyMap<string, bigint>,
): SemanticArtifacts {
  const big = (id: bigint): bigint | null => native.get(id.toString(10)) ?? null;
  const text = (id: string): string | null => native.get(id)?.toString(10) ?? null;
  const optional = (id: bigint | null | undefined): bigint | null =>
    id === null || id === undefined ? null : big(id);
  const { interaction, accessibility } = source;
  return Object.freeze({
    accessibility: Object.freeze({
      ...accessibility,
      focusedNodeId:
        accessibility.focusedNodeId === null ? null : text(accessibility.focusedNodeId),
      nodes: accessibility.nodes.flatMap((node) => {
        const id = text(node.id);
        if (id === null) return [];
        const relationships = node.relationships.flatMap((related) => text(related) ?? []);
        return [
          Object.freeze({
            ...node,
            id,
            parentId: node.parentId === null ? null : text(node.parentId),
            relationships,
          }),
        ];
      }),
      textualProjection: accessibility.textualProjection.flatMap((entry) => {
        const nodeId = text(entry.nodeId);
        return nodeId === null ? [] : [Object.freeze({ ...entry, nodeId })];
      }),
      liveUpdates: accessibility.liveUpdates.flatMap((entry) => {
        const nodeId = text(entry.nodeId);
        return nodeId === null ? [] : [Object.freeze({ ...entry, nodeId })];
      }),
    }),
    interaction: Object.freeze({
      bindings: interaction.bindings.flatMap((binding) => {
        if (binding.targetId === null || binding.targetId === undefined) return [binding];
        const targetId = big(binding.targetId);
        return targetId === null ? [] : [Object.freeze({ ...binding, targetId })];
      }),
      commandTargets: interaction.commandTargets.flatMap((target) => {
        const nodeId = big(target.nodeId);
        return nodeId === null ? [] : [Object.freeze({ ...target, nodeId })];
      }),
      focusOrder: interaction.focusOrder.flatMap((id) => big(id) ?? []),
      focusScopes: interaction.focusScopes.map((scope) => {
        const { invokerId, directional, ...rest } = scope;
        const invoker = optional(invokerId);
        return Object.freeze({
          ...rest,
          nodeIds: scope.nodeIds.flatMap((id) => big(id) ?? []),
          ...(invoker === null ? {} : { invokerId: invoker }),
          ...(directional === undefined
            ? {}
            : {
                directional: Object.freeze(
                  Object.fromEntries(
                    Object.entries(directional).flatMap(([key, id]) => {
                      const mapped = big(id);
                      return mapped === null ? [] : [[key, mapped] as const];
                    }),
                  ),
                ),
              }),
        });
      }),
      hitRegions: interaction.hitRegions.flatMap((region) => {
        const targetId = big(region.targetId);
        const ownerId = big(region.ownerId);
        return targetId === null || ownerId === null
          ? []
          : [Object.freeze({ ...region, targetId, ownerId })];
      }),
      parents: interaction.parents.flatMap((parent) => {
        const childId = big(parent.childId);
        return childId === null
          ? []
          : [Object.freeze({ childId, parentId: optional(parent.parentId) })];
      }),
      targets: interaction.targets.flatMap((target) => {
        const nodeId = big(target.nodeId);
        return nodeId === null
          ? []
          : [Object.freeze({ ...target, nodeId, parentId: optional(target.parentId) })];
      }),
    }),
  });
}

/** Equality key for "unchanged since the previous mount"; the scene revision is bookkeeping, not content. */
export function artifactsKey(artifacts: SemanticArtifacts): string {
  return JSON.stringify(
    { ...artifacts, accessibility: { ...artifacts.accessibility, revision: "" } },
    (_key, value: unknown) => (typeof value === "bigint" ? `${value.toString(10)}n` : value),
  );
}
