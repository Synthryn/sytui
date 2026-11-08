import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeGeometryTarget,
  NativeInteractionGeometry,
  NativeInteractionEvidence,
  NativeInteractionFocusCandidate,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
  NativeTargetBinding,
} from "@sytui/host-node";
import { MAX_NATIVE_INPUT_ADMISSIONS } from "@sytui/host-node/_private/native-input-publication";

export { MAX_NATIVE_INPUT_ADMISSIONS };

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
  const placements = geometry.placements.map((placement) =>
    boundGeometryPlacement(placement, byNative, placementNodes),
  );
  const hitRegionKeys = new Set<string>();
  const hitRegions = geometry.hitRegions?.map((region, index) =>
    boundGeometryHitRegion(region, index, byNative, placementsByNative, hitRegionKeys),
  );
  return Object.freeze({
    ...geometry,
    placements: Object.freeze(placements),
    ...(hitRegions === undefined ? {} : { hitRegions: Object.freeze(hitRegions) }),
  });
}

function boundGeometryPlacement(
  placement: NativeGeometryPlacement,
  bindings: ReadonlyMap<string, NativeTargetBinding>,
  placementNodes: Set<string>,
): NativeGeometryPlacement {
  const binding = bindings.get(placement.nativeNode);
  if (binding !== undefined && binding.generation !== placement.generation) {
    throw new Error(`native target binding generation mismatch for ${placement.nativeNode}`);
  }
  const node = binding?.publicNode ?? placement.node;
  if (placementNodes.has(node)) throw new Error(`native geometry contains duplicate node ${node}`);
  placementNodes.add(node);
  const ownerBinding =
    placement.nativeOwner === null ? undefined : bindings.get(placement.nativeOwner);
  const modalScope = boundOptionalGeometryScope(
    placement.modalScope,
    bindings,
    `placement ${placement.nativeNode} modal scope`,
  );
  return Object.freeze({
    ...placement,
    node,
    owner: ownerBinding?.publicNode ?? placement.owner,
    ...(modalScope === undefined ? {} : { modalScope }),
  });
}

function boundGeometryHitRegion(
  region: NativeGeometryHitRegion,
  index: number,
  bindings: ReadonlyMap<string, NativeTargetBinding>,
  placements: ReadonlyMap<string, NativeGeometryPlacement>,
  hitRegionKeys: Set<string>,
): NativeGeometryHitRegion {
  const targetPlacement = placements.get(region.target.nativeNode);
  if (targetPlacement === undefined) {
    throw new Error(`native geometry is missing hit region ${index} target placement`);
  }
  const ownerPlacement = placements.get(region.owner.nativeNode);
  if (ownerPlacement === undefined) {
    throw new Error(`native geometry is missing hit region ${index} owner placement`);
  }
  const boundTarget = boundGeometryTarget(
    region.target,
    targetPlacement,
    bindings.get(region.target.nativeNode),
    `hit region ${index} target`,
  );
  const owner = boundGeometryTarget(
    region.owner,
    ownerPlacement,
    bindings.get(region.owner.nativeNode),
    `hit region ${index} owner`,
  );
  const modalScope = boundOptionalGeometryScope(
    region.modalScope,
    bindings,
    `hit region ${index} modal scope`,
  );
  const key = `${boundTarget.node}:${boundTarget.generation}/${owner.node}:${owner.generation}`;
  if (hitRegionKeys.has(key))
    throw new Error(`native geometry contains duplicate hit region ${key}`);
  hitRegionKeys.add(key);
  return Object.freeze({
    ...region,
    target: boundTarget,
    owner,
    ...(modalScope === undefined ? {} : { modalScope }),
  });
}

function boundOptionalGeometryScope(
  scope: NativeGeometryTarget | null | undefined,
  bindings: ReadonlyMap<string, NativeTargetBinding>,
  label: string,
): NativeGeometryTarget | null | undefined {
  if (scope === undefined || scope === null) return scope;
  return boundGeometryScope(scope, bindings, label);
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

function boundGeometryScope(
  geometryTarget: NativeGeometryHitRegion["target"],
  bindings: ReadonlyMap<string, NativeTargetBinding>,
  label: string,
): NativeGeometryHitRegion["target"] {
  const binding = bindings.get(geometryTarget.nativeNode);
  if (binding !== undefined && binding.generation !== geometryTarget.generation) {
    throw new Error(`native target binding generation mismatch for ${label}`);
  }
  return Object.freeze({
    ...geometryTarget,
    node: binding?.publicNode ?? geometryTarget.node,
  });
}

// Evidence building looks up every node, so index each source array once instead of rescanning it.
function firstByKeyIndex<Item extends object>(
  keyOf: (item: Item) => string,
): (items: readonly Item[]) => ReadonlyMap<string, Item> {
  const cache = new WeakMap<readonly Item[], ReadonlyMap<string, Item>>();
  return (items) => {
    const cached = cache.get(items);
    if (cached !== undefined) return cached;
    const index = new Map<string, Item>();
    for (const item of items) {
      const key = keyOf(item);
      if (!index.has(key)) index.set(key, item);
    }
    cache.set(items, index);
    return index;
  };
}

const placementsByNode = firstByKeyIndex(
  (placement: NativeInteractionGeometry["placements"][number]) => placement.node,
);
const hitRegionsByNode = firstByKeyIndex(
  (candidate: NonNullable<NativeInteractionGeometry["hitRegions"]>[number]) =>
    candidate.target.node,
);
const targetsByNode = firstByKeyIndex(
  (entry: InputInteractionArtifactSnapshot["targets"][number]) => entry.nodeId.toString(10),
);

function placementFor(
  geometry: NativeInteractionGeometry | undefined,
  node: bigint,
): NativeGeometryPlacement | undefined {
  if (geometry === undefined) return undefined;
  return placementsByNode(geometry.placements).get(node.toString(10));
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
    return artifacts.hitRegions.flatMap((region) =>
      nativeHitRegionForArtifact(commit, region, nativeGeometry),
    );
  }
  return nativeGeometry.hitRegions.map((region) =>
    nativeHitRegionForGeometry(commit, artifacts, nativeGeometry, region),
  );
}

function nativeHitRegionForArtifact(
  commit: NativeCommitEvidence,
  region: InputInteractionArtifactSnapshot["hitRegions"][number],
  nativeGeometry: NativeInteractionGeometry | undefined,
): readonly NativeInteractionHitRegion[] {
  if (
    !hasNativePlacement(nativeGeometry, region.targetId) ||
    !hasNativePlacement(nativeGeometry, region.ownerId)
  ) {
    return [];
  }
  const nativeTarget = target(commit, region.targetId, nativeGeometry);
  const nativeOwner = target(commit, region.ownerId, nativeGeometry);
  const targetPlacement = placementFor(nativeGeometry, region.targetId);
  const ownerPlacement = placementFor(nativeGeometry, region.ownerId);
  const nativeHitRegion =
    nativeGeometry?.hitRegions === undefined
      ? undefined
      : hitRegionsByNode(nativeGeometry.hitRegions).get(region.targetId.toString(10));
  if (nativeGeometry?.hitRegions !== undefined && nativeHitRegion === undefined) {
    throw new Error(
      `native geometry is missing hit region for target ${region.targetId.toString(10)}`,
    );
  }
  const values = nativeHitRegionValues(region, targetPlacement, ownerPlacement, nativeHitRegion);
  return [
    Object.freeze({
      target: nativeTarget,
      owner: nativeOwner,
      ...values,
      layer: region.layer,
      paintOrder: nativeHitRegion?.paintOrder ?? targetPlacement?.sourceOrder ?? region.paintOrder,
      visible: nativeHitRegion?.visible ?? targetPlacement?.visible ?? region.visible,
      pointerEvents: nativeHitRegion?.pointerEvents ?? region.pointerEvents,
      disabled: nativeHitRegion?.disabled ?? region.disabled,
      ...(nativeHitRegion?.roundedMask === undefined
        ? {}
        : { roundedMask: nativeHitRegion.roundedMask }),
    }),
  ];
}

function nativeHitRegionValues(
  region: InputInteractionArtifactSnapshot["hitRegions"][number],
  targetPlacement: NativeGeometryPlacement | undefined,
  ownerPlacement: NativeGeometryPlacement | undefined,
  nativeHitRegion: NativeGeometryHitRegion | undefined,
): Pick<NativeInteractionHitRegion, "rect" | "clipRect" | "ownerSpan" | "scrollOffset"> {
  const rect = nativeHitRegion?.rect ?? targetPlacement?.rect ?? region.rect;
  const clipRect =
    nativeHitRegion === undefined
      ? (targetPlacement?.clippedRect ?? region.clipRect)
      : nativeHitRegion.clipRect;
  const ownerSpan =
    nativeHitRegion === undefined
      ? (ownerPlacement?.clippedRect ?? region.ownerSpan)
      : nativeHitRegion.ownerSpan;
  const scrollOffset = nativeHitRegion
    ? { column: nativeHitRegion.scrollOffset.columns, row: nativeHitRegion.scrollOffset.rows }
    : targetPlacement === undefined
      ? region.scrollOffset
      : undefined;
  return {
    rect: Object.freeze({ ...rect }),
    ...(clipRect === undefined ? {} : { clipRect }),
    ...(ownerSpan === undefined ? {} : { ownerSpan }),
    ...(scrollOffset === undefined ? {} : { scrollOffset }),
  };
}

function nativeHitRegionForGeometry(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  nativeGeometry: NativeInteractionGeometry,
  region: NativeGeometryHitRegion,
): NativeInteractionHitRegion {
  const targetId = BigInt(region.target.node);
  const ownerId = BigInt(region.owner.node);
  const nativeTarget = target(commit, targetId, nativeGeometry);
  const nativeOwner = target(commit, ownerId, nativeGeometry);
  const targetArtifact = targetsByNode(artifacts.targets).get(targetId.toString(10));
  const owner = targetsByNode(artifacts.targets).get(ownerId.toString(10));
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
    ...(region.roundedMask === undefined ? {} : { roundedMask: region.roundedMask }),
  });
}

function hasNativePlacement(
  geometry: NativeInteractionGeometry | undefined,
  node: bigint,
): boolean {
  return geometry === undefined ? true : placementFor(geometry, node) !== undefined;
}
