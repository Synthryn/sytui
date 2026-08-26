import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
  NativeInteractionEvidence,
  NativeInteractionFocusCandidate,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
  NativeTargetBinding,
} from "@sytui/host-node";

export const MAX_NATIVE_INPUT_ADMISSIONS = 4_096;

const MAX_NATIVE_TARGET_BINDINGS = 65_536;

function boundGeometry(
  geometry: NativeInteractionGeometry | undefined,
  bindings: readonly NativeTargetBinding[],
): NativeInteractionGeometry | undefined {
  if (geometry === undefined || bindings.length === 0) return geometry;
  if (bindings.length > MAX_NATIVE_TARGET_BINDINGS) {
    throw new Error("native target binding map exceeds its bounded limit");
  }
  const byNative = new Map<string, NativeTargetBinding>();
  const publicNodes = new Set<string>();
  for (const binding of bindings) {
    if (byNative.has(binding.nativeNode) || publicNodes.has(binding.publicNode)) {
      throw new Error("native target binding map contains duplicate nodes");
    }
    byNative.set(binding.nativeNode, binding);
    publicNodes.add(binding.publicNode);
  }
  const placementNodes = new Set<string>();
  const placements = geometry.placements.map((placement) => {
    const binding = byNative.get(placement.nativeNode);
    if (binding !== undefined && binding.generation !== placement.generation) {
      throw new Error(`native target binding generation mismatch for ${placement.nativeNode}`);
    }
    const node = binding?.publicNode ?? placement.node;
    if (placementNodes.has(node))
      throw new Error(`native geometry contains duplicate node ${node}`);
    placementNodes.add(node);
    const ownerBinding =
      placement.nativeOwner === null ? undefined : byNative.get(placement.nativeOwner);
    return Object.freeze({
      ...placement,
      node,
      owner: ownerBinding?.publicNode ?? placement.owner,
    });
  });
  return Object.freeze({ ...geometry, placements: Object.freeze(placements) });
}

function placementFor(
  geometry: NativeInteractionGeometry | undefined,
  node: bigint,
): NativeGeometryPlacement | undefined {
  if (geometry === undefined) return undefined;
  return geometry.placements.find((placement) => placement.node === node.toString(10));
}

function generationFor(
  commit: NativeCommitEvidence,
  node: bigint,
  geometry: NativeInteractionGeometry | undefined,
): bigint {
  const placement = placementFor(geometry, node);
  if (placement === undefined) {
    if (geometry !== undefined) {
      throw new Error(`native geometry is missing retained node ${node.toString(10)}`);
    }
    return 1n;
  }
  return BigInt(placement.generation);
}

function target(
  commit: NativeCommitEvidence,
  node: bigint,
  geometry: NativeInteractionGeometry | undefined,
): NativeInteractionTarget {
  return Object.freeze({
    session: BigInt(commit.sessionGeneration),
    node,
    generation: generationFor(commit, node, geometry),
  });
}

function geometryRect(
  placement: NativeGeometryPlacement,
  field: "rect" | "clippedRect",
): NativeGeometryPlacement["rect"] | null {
  const rect = placement[field];
  return rect === null ? null : Object.freeze({ ...rect });
}

export function nativeEvidence(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry | undefined = commit.geometry,
  targetBindings: readonly NativeTargetBinding[] = [],
): NativeInteractionEvidence {
  const nativeGeometry = boundGeometry(geometry, targetBindings);
  const targets = Object.freeze(
    artifacts.targets.map((entry) => target(commit, entry.nodeId, nativeGeometry)),
  );
  const hitRegions: readonly NativeInteractionHitRegion[] = Object.freeze(
    artifacts.hitRegions.map((region) => {
      const nativeTarget = target(commit, region.targetId, nativeGeometry);
      const nativeOwner = target(commit, region.ownerId, nativeGeometry);
      const targetPlacement = placementFor(nativeGeometry, region.targetId);
      const ownerPlacement = placementFor(nativeGeometry, region.ownerId);
      const nativeRect =
        targetPlacement === undefined ? Object.freeze({ ...region.rect }) : targetPlacement.rect;
      const nativeClipRect =
        targetPlacement === undefined
          ? region.clipRect
          : geometryRect(targetPlacement, "clippedRect");
      const nativeOwnerSpan =
        ownerPlacement === undefined
          ? region.ownerSpan
          : geometryRect(ownerPlacement, "clippedRect");
      const nativeScrollOffset =
        targetPlacement === undefined
          ? region.scrollOffset
          : Object.freeze({
              column: targetPlacement.scrollOffset.columns,
              row: targetPlacement.scrollOffset.rows,
            });
      return Object.freeze({
        target: nativeTarget,
        owner: nativeOwner,
        rect: Object.freeze({ ...nativeRect }),
        ...(nativeClipRect === undefined ? {} : { clipRect: nativeClipRect }),
        ...(nativeOwnerSpan === undefined ? {} : { ownerSpan: nativeOwnerSpan }),
        ...(nativeScrollOffset === undefined ? {} : { scrollOffset: nativeScrollOffset }),
        layer: region.layer,
        paintOrder: targetPlacement?.sourceOrder ?? region.paintOrder,
        visible: targetPlacement?.visible ?? region.visible,
      });
    }),
  );
  const focusCandidates: NativeInteractionFocusCandidate[] = [];
  for (const scope of artifacts.focusScopes) {
    for (const [key, targetNode] of Object.entries(scope.directional ?? {})) {
      const separator = key.lastIndexOf(":");
      if (separator <= 0) continue;
      const sourceNode = BigInt(key.slice(0, separator));
      const direction = key.slice(separator + 1);
      if (
        direction !== "up" &&
        direction !== "down" &&
        direction !== "left" &&
        direction !== "right"
      )
        continue;
      focusCandidates.push(
        Object.freeze({
          source: target(commit, sourceNode, nativeGeometry),
          direction,
          target: target(commit, targetNode, nativeGeometry),
        }),
      );
    }
  }
  return Object.freeze({
    sessionGeneration: commit.sessionGeneration,
    sceneRevision: commit.sceneRevision,
    targets,
    commit: Object.freeze({
      ...commit,
      ...(nativeGeometry === undefined ? {} : { geometry: nativeGeometry }),
    }),
    hitRegions,
    focusCandidates: Object.freeze(focusCandidates),
  });
}
