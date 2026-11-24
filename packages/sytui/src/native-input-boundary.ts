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
} from "./host/index.ts";
import { recordArrayPatch } from "./runtime/array-patch.ts";
import { incrementalIndex } from "./host/incremental-index.ts";
import {
  MAX_PATCHED_ENTRIES,
  boundGeometry,
  replacedBy,
  sameFixedPlacement,
  sameHitRegionPair,
  sameRecords,
} from "./native-geometry-binding.ts";
import { MAX_NATIVE_INPUT_ADMISSIONS } from "./host/native-input-publication-private.ts";

export { MAX_NATIVE_INPUT_ADMISSIONS };

// Evidence building looks up every node: each source array is indexed from the previous one's index.
const placementsByNode = incrementalIndex(
  (placement: NativeInteractionGeometry["placements"][number]) => placement.node,
  (placement) => placement,
  true,
);
const hitRegionsByNode = incrementalIndex(
  (candidate: NonNullable<NativeInteractionGeometry["hitRegions"]>[number]) =>
    candidate.target.node,
  (candidate) => candidate,
  true,
);
const targetsByNode = incrementalIndex(
  (entry: InputInteractionArtifactSnapshot["targets"][number]) => entry.nodeId.toString(10),
  (entry) => entry,
  true,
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

const PLACEMENT_TARGETS = new WeakMap<
  NativeGeometryPlacement,
  { readonly session: bigint; readonly result: NativeInteractionTarget }
>();

function target(
  commit: NativeCommitEvidence,
  node: bigint,
  geometry: NativeInteractionGeometry | undefined,
): NativeInteractionTarget {
  const placement = placementFor(geometry, node);
  const session = BigInt(commit.sessionGeneration);
  const known = placement === undefined ? undefined : PLACEMENT_TARGETS.get(placement);
  if (known !== undefined && known.session === session && known.result.node === node) {
    return known.result;
  }
  const result: NativeInteractionTarget = Object.freeze({
    session,
    node,
    generation: generationFor(commit, node, geometry),
  });
  if (placement !== undefined) PLACEMENT_TARGETS.set(placement, { session, result });
  return result;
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

interface EvidenceCore {
  readonly targets: InputInteractionArtifactSnapshot["targets"];
  readonly hitRegionSource: InputInteractionArtifactSnapshot["hitRegions"];
  readonly focusScopes: InputInteractionArtifactSnapshot["focusScopes"];
  readonly placements: readonly NativeGeometryPlacement[] | undefined;
  readonly geometryHitRegions: readonly NativeGeometryHitRegion[] | undefined;
  readonly bindings: readonly NativeTargetBinding[];
  readonly session: bigint;
  readonly boundPlacements: readonly NativeGeometryPlacement[] | undefined;
  readonly boundHitRegions: readonly NativeGeometryHitRegion[] | undefined;
  readonly nativeTargets: readonly NativeInteractionTarget[];
  readonly nativeHitRegions: readonly NativeInteractionHitRegion[];
  readonly focusCandidates: readonly NativeInteractionFocusCandidate[];
}

// A commit that moves nothing hands in the placement and hit-region arrays it did before (the
// assembler shares unchanged arrays), and its targets, scopes and bindings are the previous
// records, in the same arrays or in new ones. Every array derived from them is then identical too,
// so the previous commit's derived arrays are returned as they are.
let lastEvidenceCore: EvidenceCore | undefined;

// Evidence reads only a scope's directional routes.
const fixedScope = (scope: InputInteractionArtifactSnapshot["focusScopes"][number]): boolean =>
  Object.isFrozen(scope) && (scope.directional === undefined || Object.isFrozen(scope.directional));

function evidenceCoreMatches(
  core: EvidenceCore | undefined,
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry | undefined,
  bindings: readonly NativeTargetBinding[],
  session: bigint,
): core is EvidenceCore {
  return (
    core !== undefined &&
    core.session === session &&
    sameRecords(core.targets, artifacts.targets, Object.isFrozen) &&
    (core.hitRegionSource === artifacts.hitRegions ||
      (core.hitRegionSource.length === 0 && artifacts.hitRegions.length === 0)) &&
    sameRecords(core.focusScopes, artifacts.focusScopes, fixedScope) &&
    core.placements === geometry?.placements &&
    core.geometryHitRegions === geometry?.hitRegions &&
    sameRecords(core.bindings, bindings, Object.isFrozen)
  );
}

export function nativeEvidence(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry | undefined = commit.geometry,
  targetBindings: readonly NativeTargetBinding[] = [],
): NativeInteractionEvidence {
  const session = BigInt(commit.sessionGeneration);
  const reused = evidenceCoreMatches(lastEvidenceCore, artifacts, geometry, targetBindings, session)
    ? lastEvidenceCore
    : undefined;
  const nativeGeometry =
    reused === undefined
      ? boundGeometry(geometry, targetBindings)
      : geometry === undefined
        ? undefined
        : Object.freeze({
            ...geometry,
            placements: reused.boundPlacements ?? geometry.placements,
            ...(reused.boundHitRegions === undefined ? {} : { hitRegions: reused.boundHitRegions }),
          });
  if (nativeGeometry !== undefined && !geometryWitnessMatches(nativeGeometry, commit)) {
    if (nativeGeometry.witness !== undefined) {
      throw new Error("native geometry witness does not match its applied commit");
    }
  }
  const core =
    reused ??
    patchEvidenceCore(
      lastEvidenceCore,
      commit,
      artifacts,
      geometry,
      targetBindings,
      nativeGeometry,
      session,
    ) ??
    deriveEvidenceCore(commit, artifacts, geometry, targetBindings, nativeGeometry, session);
  lastEvidenceCore = core;
  return Object.freeze({
    sessionGeneration: commit.sessionGeneration,
    sceneRevision: commit.sceneRevision,
    targets: core.nativeTargets,
    commit: Object.freeze({
      ...commit,
      ...(nativeGeometry === undefined ? {} : { geometry: nativeGeometry }),
    }),
    ...(nativeGeometry?.hitRegions !== undefined || artifacts.hitRegions.length > 0
      ? { hitRegions: core.nativeHitRegions }
      : {}),
    focusCandidates: core.focusCandidates,
  });
}

function deriveEvidenceCore(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry | undefined,
  bindings: readonly NativeTargetBinding[],
  nativeGeometry: NativeInteractionGeometry | undefined,
  session: bigint,
): EvidenceCore {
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
  return {
    targets: artifacts.targets,
    hitRegionSource: artifacts.hitRegions,
    focusScopes: artifacts.focusScopes,
    placements: geometry?.placements,
    geometryHitRegions: geometry?.hitRegions,
    bindings,
    session,
    boundPlacements: nativeGeometry?.placements,
    boundHitRegions: nativeGeometry?.hitRegions,
    nativeTargets: targets,
    nativeHitRegions: hitRegions,
    focusCandidates: Object.freeze(focusCandidates),
  };
}

type ArtifactRegion = InputInteractionArtifactSnapshot["hitRegions"][number];

// Where each node is the target or owner of an artifact hit region, indexed once per array.
const ARTIFACT_REGION_POSITIONS = new WeakMap<
  readonly ArtifactRegion[],
  ReadonlyMap<string, readonly number[]>
>();

function artifactRegionPositions(
  regions: readonly ArtifactRegion[],
): ReadonlyMap<string, readonly number[]> {
  const known = ARTIFACT_REGION_POSITIONS.get(regions);
  if (known !== undefined) return known;
  const built = new Map<string, number[]>();
  const add = (node: bigint, position: number): void => {
    const key = node.toString(10);
    const positions = built.get(key);
    if (positions === undefined) built.set(key, [position]);
    else if (positions.at(-1) !== position) positions.push(position);
  };
  regions.forEach((region, position) => {
    add(region.targetId, position);
    add(region.ownerId, position);
  });
  ARTIFACT_REGION_POSITIONS.set(regions, built);
  return built;
}

/**
 * The evidence core of the commit that replaced a few placements and hit regions of the last
 * core's geometry, under the same semantic artifacts and bindings. A replaced placement that keeps
 * its node and generation leaves every target and focus candidate as it was; only the hit regions
 * that read a replaced placement or region are built again. `undefined` when anything else moved.
 */
function patchEvidenceCore(
  core: EvidenceCore | undefined,
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry | undefined,
  bindings: readonly NativeTargetBinding[],
  nativeGeometry: NativeInteractionGeometry | undefined,
  session: bigint,
): EvidenceCore | undefined {
  if (
    core === undefined ||
    geometry === undefined ||
    nativeGeometry === undefined ||
    core.boundPlacements === undefined ||
    core.session !== session ||
    !sameRecords(core.targets, artifacts.targets, Object.isFrozen) ||
    core.hitRegionSource !== artifacts.hitRegions ||
    !sameRecords(core.focusScopes, artifacts.focusScopes, fixedScope) ||
    !sameRecords(core.bindings, bindings, Object.isFrozen)
  ) {
    return undefined;
  }
  // Native hit regions carry their own rectangles: a placement that only moved changes none of
  // the regions built from it.
  const placementPositions = replacedBy(
    nativeGeometry.placements,
    core.boundPlacements,
    sameFixedPlacement,
    nativeGeometry.hitRegions !== undefined,
  );
  const regionPositions = replacedBy(
    nativeGeometry.hitRegions,
    core.boundHitRegions,
    sameHitRegionPair,
  );
  if (placementPositions === undefined || regionPositions === undefined) return undefined;
  const patchedRegions = patchNativeHitRegions(
    core,
    commit,
    artifacts,
    nativeGeometry,
    session,
    placementPositions,
    regionPositions,
  );
  if (patchedRegions === undefined) return undefined;
  return {
    ...core,
    placements: geometry.placements,
    geometryHitRegions: geometry.hitRegions,
    boundPlacements: nativeGeometry.placements,
    boundHitRegions: nativeGeometry.hitRegions,
    nativeHitRegions: patchedRegions,
  };
}

function patchNativeHitRegions(
  core: EvidenceCore,
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  nativeGeometry: NativeInteractionGeometry,
  session: bigint,
  placementPositions: readonly number[],
  regionPositions: readonly number[],
): readonly NativeInteractionHitRegion[] | undefined {
  if (placementPositions.length === 0 && regionPositions.length === 0) return core.nativeHitRegions;
  const previous = core.nativeHitRegions;
  const patched = [...previous];
  const changed = new Set<number>();
  if (nativeGeometry.hitRegions === undefined || artifacts.hitRegions.length > 0) {
    // Each artifact region builds exactly one evidence region from its target and owner nodes.
    if (previous.length !== artifacts.hitRegions.length) return undefined;
    const byNode = artifactRegionPositions(artifacts.hitRegions);
    const nodes = [
      ...placementPositions.map((position) => nativeGeometry.placements[position]?.node),
      ...regionPositions.map((position) => nativeGeometry.hitRegions?.[position]?.target.node),
    ];
    for (const node of nodes) {
      if (node === undefined) return undefined;
      for (const position of byNode.get(node) ?? []) changed.add(position);
    }
    if (changed.size > MAX_PATCHED_ENTRIES) return undefined;
    for (const position of changed) {
      const region = artifacts.hitRegions[position];
      const built =
        region === undefined ? [] : nativeHitRegionForArtifact(commit, region, nativeGeometry);
      const [only] = built;
      if (only === undefined || built.length !== 1) return undefined;
      patched[position] = only;
    }
  } else {
    if (previous.length !== nativeGeometry.hitRegions.length) return undefined;
    for (const position of regionPositions) {
      const region = nativeGeometry.hitRegions[position];
      if (region === undefined) return undefined;
      patched[position] = nativeHitRegionForGeometry(
        commit,
        artifacts,
        nativeGeometry,
        region,
        session,
      );
      changed.add(position);
    }
  }
  const next = Object.freeze(patched);
  recordArrayPatch(
    next,
    previous,
    [...changed].toSorted((a, b) => a - b),
  );
  return next;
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
  const session = BigInt(commit.sessionGeneration);
  return nativeGeometry.hitRegions.map((region) =>
    nativeHitRegionForGeometry(commit, artifacts, nativeGeometry, region, session),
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
      // Without native hit regions the publisher's paint order stands: a placement's source
      // order is layout order, which z-index does not follow.
      paintOrder: nativeHitRegion?.paintOrder ?? region.paintOrder,
      visible: nativeHitRegion?.visible ?? targetPlacement?.visible ?? region.visible,
      pointerEvents: nativeHitRegion?.pointerEvents ?? region.pointerEvents,
      ...(nativeHitRegion?.disabled === undefined && region.disabled === undefined
        ? {}
        : { disabled: nativeHitRegion?.disabled ?? region.disabled }),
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

interface GeometryHitRegionMemo {
  readonly session: bigint;
  readonly targetGeneration: string;
  readonly ownerGeneration: string;
  readonly layer: NativeInteractionHitRegion["layer"];
  readonly pointerEvents: NativeInteractionHitRegion["pointerEvents"];
  readonly disabled: boolean;
  readonly result: NativeInteractionHitRegion;
}

const GEOMETRY_HIT_REGIONS = new WeakMap<NativeGeometryHitRegion, GeometryHitRegionMemo>();

// The region, the generations of its two placements and the semantic facts it reads fix the
// output: a placement that moved or was bound again yields the same targets, so the memo holds
// the generations, not the placement records.
function nativeHitRegionForGeometry(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  nativeGeometry: NativeInteractionGeometry,
  region: NativeGeometryHitRegion,
  session: bigint,
): NativeInteractionHitRegion {
  const placements = placementsByNode(nativeGeometry.placements);
  const artifactTargets = targetsByNode(artifacts.targets);
  const targetPlacement = placements.get(region.target.node);
  const ownerPlacement = placements.get(region.owner.node);
  const targetArtifact = artifactTargets.get(region.target.node);
  const known = GEOMETRY_HIT_REGIONS.get(region);
  if (
    known !== undefined &&
    targetArtifact !== undefined &&
    targetPlacement !== undefined &&
    ownerPlacement !== undefined &&
    known.session === session &&
    known.targetGeneration === targetPlacement.generation &&
    known.ownerGeneration === ownerPlacement.generation &&
    known.layer === targetArtifact.layer &&
    known.pointerEvents === targetArtifact.pointerEvents &&
    known.disabled === targetArtifact.disabled &&
    artifactTargets.has(region.owner.node)
  ) {
    return known.result;
  }
  const result = buildHitRegionForGeometry(commit, artifacts, nativeGeometry, region);
  if (
    targetPlacement !== undefined &&
    ownerPlacement !== undefined &&
    targetArtifact !== undefined
  ) {
    GEOMETRY_HIT_REGIONS.set(region, {
      session,
      targetGeneration: targetPlacement.generation,
      ownerGeneration: ownerPlacement.generation,
      layer: targetArtifact.layer,
      pointerEvents: targetArtifact.pointerEvents,
      disabled: targetArtifact.disabled,
      result,
    });
  }
  return result;
}

function buildHitRegionForGeometry(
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
