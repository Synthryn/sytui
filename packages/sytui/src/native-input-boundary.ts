import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeGeometryHitRegion,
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
  if (geometry === undefined) return undefined;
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
  const placementsByNative = new Map<string, NativeGeometryPlacement>();
  for (const placement of geometry.placements) {
    if (placementsByNative.has(placement.nativeNode)) {
      throw new Error(`native geometry contains duplicate native node ${placement.nativeNode}`);
    }
    placementsByNative.set(placement.nativeNode, placement);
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
  const hitRegionKeys = new Set<string>();
  const hitRegions = geometry.hitRegions?.map((region, index) => {
    const targetPlacement = placementsByNative.get(region.target.nativeNode);
    if (targetPlacement === undefined) {
      throw new Error(`native geometry is missing hit region ${index} target placement`);
    }
    const ownerPlacement = placementsByNative.get(region.owner.nativeNode);
    if (ownerPlacement === undefined) {
      throw new Error(`native geometry is missing hit region ${index} owner placement`);
    }
    const boundTarget = boundGeometryTarget(
      region.target,
      targetPlacement,
      byNative.get(region.target.nativeNode),
      `hit region ${index} target`,
    );
    const owner = boundGeometryTarget(
      region.owner,
      ownerPlacement,
      byNative.get(region.owner.nativeNode),
      `hit region ${index} owner`,
    );
    const key = `${boundTarget.node}:${boundTarget.generation}/${owner.node}:${owner.generation}`;
    if (hitRegionKeys.has(key)) {
      throw new Error(`native geometry contains duplicate hit region ${key}`);
    }
    hitRegionKeys.add(key);
    return Object.freeze({ ...region, target: boundTarget, owner });
  });
  return Object.freeze({
    ...geometry,
    placements: Object.freeze(placements),
    ...(hitRegions === undefined ? {} : { hitRegions: Object.freeze(hitRegions) }),
  });
}

function boundGeometryTarget(
  geometryTarget: NativeGeometryHitRegion["target"],
  placement: NativeGeometryPlacement,
  binding: NativeTargetBinding | undefined,
  label: string,
): NativeGeometryHitRegion["target"] {
  if (binding !== undefined && binding.generation !== geometryTarget.generation) {
    throw new Error(`native target binding generation mismatch for ${label}`);
  }
  if (placement.generation !== geometryTarget.generation) {
    throw new Error(`native geometry generation mismatch for ${label}`);
  }
  const node = binding?.publicNode ?? placement.node;
  if (geometryTarget.node !== placement.node && geometryTarget.node !== node) {
    throw new Error(`native geometry node mismatch for ${label}`);
  }
  return Object.freeze({
    ...geometryTarget,
    node,
  });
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

function geometryWitnessMatches(
  geometry: NativeInteractionGeometry,
  commit: NativeCommitEvidence,
): boolean {
  const witness = geometry.witness;
  if (witness === undefined) return false;
  return (
    witness.transaction === commit.transaction &&
    witness.sessionGeneration === commit.sessionGeneration.toString(10) &&
    witness.sceneRevision === commit.sceneRevision.toString(10) &&
    witness.rootEpoch === commit.rootEpoch.toString(10) &&
    witness.columns === commit.viewport.columns &&
    witness.rows === commit.viewport.rows
  );
}

export function nativeEvidence(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry | undefined = commit.geometry,
  targetBindings: readonly NativeTargetBinding[] = [],
): NativeInteractionEvidence {
  const nativeGeometry = boundGeometry(geometry, targetBindings);
  if (nativeGeometry !== undefined && !geometryWitnessMatches(nativeGeometry, commit)) {
    if (nativeGeometry.witness !== undefined) {
      throw new Error("native geometry witness does not match its applied commit");
    }
  }
  const targets = Object.freeze(
    artifacts.targets
      .filter((entry) => hasNativePlacement(nativeGeometry, entry.nodeId))
      .map((entry) => target(commit, entry.nodeId, nativeGeometry)),
  );
  const hitRegions: readonly NativeInteractionHitRegion[] = Object.freeze(
    nativeHitRegions(commit, artifacts, nativeGeometry),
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
      if (
        !hasNativePlacement(nativeGeometry, sourceNode) ||
        !hasNativePlacement(nativeGeometry, targetNode)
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
    ...(nativeGeometry?.hitRegions !== undefined || artifacts.hitRegions.length > 0
      ? { hitRegions }
      : {}),
    focusCandidates: Object.freeze(focusCandidates),
  });
}

function nativeHitRegions(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  nativeGeometry: NativeInteractionGeometry | undefined,
): readonly NativeInteractionHitRegion[] {
  if (nativeGeometry?.hitRegions === undefined || artifacts.hitRegions.length > 0) {
    return artifacts.hitRegions.flatMap((region) => {
      if (
        !hasNativePlacement(nativeGeometry, region.targetId) ||
        !hasNativePlacement(nativeGeometry, region.ownerId)
      )
        return [];
      const nativeTarget = target(commit, region.targetId, nativeGeometry);
      const nativeOwner = target(commit, region.ownerId, nativeGeometry);
      const targetPlacement = placementFor(nativeGeometry, region.targetId);
      const ownerPlacement = placementFor(nativeGeometry, region.ownerId);
      const nativeHitRegion = nativeGeometry?.hitRegions?.find(
        (candidate) => candidate.target.node === region.targetId.toString(10),
      );
      if (nativeGeometry?.hitRegions !== undefined && nativeHitRegion === undefined) {
        throw new Error(
          `native geometry is missing hit region for target ${region.targetId.toString(10)}`,
        );
      }
      const nativeRect =
        nativeHitRegion?.rect ??
        (targetPlacement === undefined ? Object.freeze({ ...region.rect }) : targetPlacement.rect);
      const nativeClipRect =
        nativeHitRegion !== undefined
          ? nativeHitRegion.clipRect
          : targetPlacement === undefined
            ? region.clipRect
            : geometryRect(targetPlacement, "clippedRect");
      const nativeOwnerSpan =
        nativeHitRegion !== undefined
          ? nativeHitRegion.ownerSpan
          : ownerPlacement === undefined
            ? region.ownerSpan
            : geometryRect(ownerPlacement, "clippedRect");
      // Native placement rectangles are already translated into the viewport
      // by the layout solver. Reapplying the placement's own offset would
      // double-translate this interaction region.
      const nativeScrollOffset =
        nativeHitRegion !== undefined
          ? Object.freeze({
              column: nativeHitRegion.scrollOffset.columns,
              row: nativeHitRegion.scrollOffset.rows,
            })
          : targetPlacement === undefined
            ? region.scrollOffset
            : undefined;
      return [
        Object.freeze({
          target: nativeTarget,
          owner: nativeOwner,
          rect: Object.freeze({ ...nativeRect }),
          ...(nativeClipRect === undefined ? {} : { clipRect: nativeClipRect }),
          ...(nativeOwnerSpan === undefined ? {} : { ownerSpan: nativeOwnerSpan }),
          ...(nativeScrollOffset === undefined ? {} : { scrollOffset: nativeScrollOffset }),
          layer: region.layer,
          paintOrder:
            nativeHitRegion?.paintOrder ?? targetPlacement?.sourceOrder ?? region.paintOrder,
          visible: nativeHitRegion?.visible ?? targetPlacement?.visible ?? region.visible,
        }),
      ];
    });
  }
  return nativeGeometry.hitRegions.map((region) => {
    const targetId = BigInt(region.target.node);
    const ownerId = BigInt(region.owner.node);
    const nativeTarget = target(commit, targetId, nativeGeometry);
    const nativeOwner = target(commit, ownerId, nativeGeometry);
    const targetArtifact = artifacts.targets.find((entry) => entry.nodeId === targetId);
    const owner = artifacts.targets.find((entry) => entry.nodeId === ownerId);
    if (targetArtifact === undefined || owner === undefined) {
      throw new Error("native geometry references a target absent from semantic artifacts");
    }
    return Object.freeze({
      target: nativeTarget,
      owner: nativeOwner,
      rect: Object.freeze({ ...region.rect }),
      ...(region.clipRect === undefined ? {} : { clipRect: region.clipRect }),
      ...(region.ownerSpan === undefined ? {} : { ownerSpan: region.ownerSpan }),
      scrollOffset: Object.freeze({
        column: region.scrollOffset.columns,
        row: region.scrollOffset.rows,
      }),
      layer: targetArtifact.layer,
      paintOrder: region.paintOrder,
      visible: region.visible,
      pointerEvents: targetArtifact.pointerEvents,
      disabled: targetArtifact.disabled,
    });
  });
}

function hasNativePlacement(
  geometry: NativeInteractionGeometry | undefined,
  node: bigint,
): boolean {
  return geometry === undefined
    ? true
    : geometry.placements.some((placement) => placement.node === node.toString(10));
}
