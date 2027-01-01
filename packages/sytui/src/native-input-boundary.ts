import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeGeometryHitRegion,
  NativeInteractionGeometry,
  NativeInteractionEvidence,
  NativeInteractionFocusCandidate,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
  NativeTargetBinding,
} from "./host/index.ts";
import {
  carried,
  isInPlace,
  isSame,
  listEdit,
  merged,
  patchedArray,
  type ListEdit,
} from "./runtime/list-edit.ts";
import { incrementalIndex, positionIndex } from "./host/incremental-index.ts";
import {
  MAX_PATCHED_ENTRIES,
  boundGeometry,
  fixedEdit,
  isPatch,
  lostPlacements,
  placementsByNode,
} from "./native-geometry-binding.ts";
import {
  geometryOf,
  placementsOf,
  type PlacementIdentity,
  type PlacementList,
} from "./host/placement-list.ts";
import { MAX_NATIVE_INPUT_ADMISSIONS } from "./host/native-input-publication-private.ts";

export { MAX_NATIVE_INPUT_ADMISSIONS };

// Evidence building looks up every node: each source array is indexed from the previous one's index.
const hitRegionsByNode = incrementalIndex(
  (candidate: NativeInteractionGeometry["hitRegions"][number]) => candidate.target.node,
  (candidate) => candidate,
  true,
);
const targetsByNode = positionIndex(
  (targets: InputInteractionArtifactSnapshot["targets"], position) => targets[position],
  (entry) => entry.nodeId.toString(10),
  true,
);

function placementFor(
  geometry: NativeInteractionGeometry | undefined,
  node: bigint,
): PlacementIdentity | undefined {
  if (geometry === undefined) return undefined;
  return placementsByNode(placementsOf(geometry)).get(node.toString(10));
}

function generationFor(node: bigint, geometry: NativeInteractionGeometry | undefined): bigint {
  const placement = placementFor(geometry, node);
  if (placement === undefined) {
    if (geometry !== undefined) {
      throw new Error(`native geometry is missing retained node ${node.toString(10)}`);
    }
    return 1n;
  }
  return BigInt(placement.generation);
}

// The last target of each node, so that one which moved, or whose neighbours changed, keeps its own.
const TARGETS = new Map<bigint, NativeInteractionTarget>();
/** How many targets of nodes that are gone may stay before they are dropped. */
const MAX_STALE_TARGETS = 1024;

function target(
  commit: NativeCommitEvidence,
  node: bigint,
  geometry: NativeInteractionGeometry | undefined,
): NativeInteractionTarget {
  const session = BigInt(commit.sessionGeneration);
  const generation = generationFor(node, geometry);
  const known = TARGETS.get(node);
  if (known?.session === session && known.generation === generation) return known;
  const result: NativeInteractionTarget = Object.freeze({ session, node, generation });
  TARGETS.set(node, result);
  return result;
}

function geometryWitnessMatches(
  witness: NativeInteractionGeometry["witness"],
  commit: NativeCommitEvidence,
): boolean {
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
  readonly placements: PlacementList | undefined;
  readonly geometryHitRegions: readonly NativeGeometryHitRegion[] | undefined;
  readonly bindings: readonly NativeTargetBinding[];
  readonly session: bigint;
  readonly boundPlacements: PlacementList | undefined;
  readonly boundHitRegions: readonly NativeGeometryHitRegion[] | undefined;
  readonly nativeTargets: readonly NativeInteractionTarget[];
  /** The positions of `targets` without a placement, which have no native target. */
  readonly unplaced: readonly number[];
  readonly nativeHitRegions: readonly NativeInteractionHitRegion[];
  readonly focusCandidates: readonly NativeInteractionFocusCandidate[];
}

// The assembler shares unchanged arrays, so a commit that moves nothing reuses the previous
// commit's derived arrays as they are.
let lastEvidenceCore: EvidenceCore | undefined;

// Evidence reads only a scope's directional routes.
const fixedScope = (scope: InputInteractionArtifactSnapshot["focusScopes"][number]): boolean =>
  Object.isFrozen(scope) && (scope.directional === undefined || Object.isFrozen(scope.directional));

// A scene without semantic hit regions publishes a new empty array each time.
const sameHitRegionSource = (
  known: InputInteractionArtifactSnapshot["hitRegions"],
  next: InputInteractionArtifactSnapshot["hitRegions"],
): boolean => known === next || (known.length === 0 && next.length === 0);

/** The edit of the targets since `core`, when nothing else that evidence reads forbids a patch. */
function targetEdit(
  core: EvidenceCore | undefined,
  artifacts: InputInteractionArtifactSnapshot,
  session: bigint,
): ListEdit | undefined {
  return core !== undefined &&
    core.session === session &&
    sameHitRegionSource(core.hitRegionSource, artifacts.hitRegions) &&
    sameRoutes(core.focusScopes, artifacts.focusScopes)
    ? fixedEdit(core.targets, artifacts.targets, Object.isFrozen)
    : undefined;
}

/** Evidence reads only the directional routes of a scope. */
function sameRoutes(
  known: InputInteractionArtifactSnapshot["focusScopes"],
  next: InputInteractionArtifactSnapshot["focusScopes"],
): boolean {
  const edit = fixedEdit(known, next, fixedScope);
  return (
    (edit !== undefined && isSame(edit)) ||
    [...known, ...next].every((scope) => Object.isFrozen(scope) && scope.directional === undefined)
  );
}

function evidenceCoreMatches(
  core: EvidenceCore,
  geometry: NativeInteractionGeometry | undefined,
  bindings: readonly NativeTargetBinding[],
  targets: ListEdit,
): boolean {
  const bound = fixedEdit(core.bindings, bindings, Object.isFrozen);
  return (
    isSame(targets) &&
    core.placements === placementsOf(geometry) &&
    core.geometryHitRegions === geometry?.hitRegions &&
    bound !== undefined &&
    isSame(bound)
  );
}

export function nativeEvidence(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry | undefined = commit.geometry,
  targetBindings: readonly NativeTargetBinding[] = [],
): NativeInteractionEvidence {
  const session = BigInt(commit.sessionGeneration);
  const last = lastEvidenceCore;
  const targets = targetEdit(last, artifacts, session);
  const reused =
    last !== undefined &&
    targets !== undefined &&
    evidenceCoreMatches(last, geometry, targetBindings, targets)
      ? last
      : undefined;
  const nativeGeometry =
    reused === undefined
      ? boundGeometry(geometry, targetBindings)
      : geometry === undefined
        ? undefined
        : geometryOf(
            geometry,
            reused.boundPlacements ?? placementsOf(geometry),
            reused.boundHitRegions ?? geometry.hitRegions,
          );
  if (nativeGeometry !== undefined && !geometryWitnessMatches(nativeGeometry.witness, commit)) {
    throw new Error("native geometry witness does not match its applied commit");
  }
  const core =
    reused ??
    (last === undefined || targets === undefined || geometry === undefined
      ? undefined
      : patchEvidenceCore(
          last,
          { commit, artifacts, geometry, bindings: targetBindings, nativeGeometry },
          targets,
        )) ??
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
    ...(nativeGeometry !== undefined || artifacts.hitRegions.length > 0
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
  const unplaced = artifacts.targets.flatMap((entry, position) =>
    hasNativePlacement(nativeGeometry, entry.nodeId) ? [] : [position],
  );
  const targets = Object.freeze(
    artifacts.targets
      .filter((entry) => hasNativePlacement(nativeGeometry, entry.nodeId))
      .map((entry) => target(commit, entry.nodeId, nativeGeometry)),
  );
  if (TARGETS.size > targets.length * 2 + MAX_STALE_TARGETS) {
    TARGETS.clear();
    for (const entry of targets) TARGETS.set(entry.node, entry);
  }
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
    placements: placementsOf(geometry),
    geometryHitRegions: geometry?.hitRegions,
    bindings,
    session,
    boundPlacements: placementsOf(nativeGeometry),
    boundHitRegions: nativeGeometry?.hitRegions,
    nativeTargets: targets,
    unplaced,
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

interface EvidenceSources {
  readonly commit: NativeCommitEvidence;
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly geometry: NativeInteractionGeometry;
  readonly bindings: readonly NativeTargetBinding[];
  readonly nativeGeometry: NativeInteractionGeometry | undefined;
}

/**
 * The evidence of a commit that changed, added or removed few targets, placements and regions of
 * the last one: only those are derived. `undefined` when what is kept may read a changed one.
 */
function patchEvidenceCore(
  core: EvidenceCore,
  sources: EvidenceSources,
  targets: ListEdit,
): EvidenceCore | undefined {
  const { artifacts, geometry, bindings, nativeGeometry } = sources;
  const { boundPlacements, boundHitRegions } = core;
  if (nativeGeometry === undefined || boundPlacements === undefined || !isPatch(targets)) {
    return undefined;
  }
  const placements = placementsOf(nativeGeometry);
  // Native hit regions carry their own rectangles, so a placement that only moved changes none.
  const placementEdit = listEdit(placements, boundPlacements, true);
  const regionEdit = boundHitRegions && listEdit(nativeGeometry.hitRegions, boundHitRegions);
  if (!isPatch(placementEdit) || !isPatch(regionEdit)) return undefined;
  const placed = placementsByNode(placements);
  const lost = lostPlacements(boundPlacements, placementEdit, placed, ({ node }) => node);
  const before = new Set(
    placementEdit.gone.map((position) => boundPlacements.identityAt(position)?.node),
  );
  const joined = placementEdit.fresh
    .flatMap((position) => placements.identityAt(position)?.node ?? [])
    .filter((node) => !before.has(node));
  const gone = goneTargets(core.targets, artifacts.targets, targets);
  if (gone === undefined) return undefined;
  const missing = new Set([...lost, ...gone]);
  if (
    (missing.size + joined.length > 0 && core.focusCandidates.length > 0) ||
    (missing.size > 0 &&
      nativeGeometry.hitRegions.some(
        (region) => missing.has(region.target.node) || missing.has(region.owner.node),
      ))
  ) {
    return undefined;
  }
  const patchedRegions =
    artifacts.hitRegions.length === 0
      ? patchGeometryRegions(core, sources, nativeGeometry, regionEdit)
      : isSame(targets) && missing.size + joined.length === 0
        ? patchArtifactRegions(core, sources, nativeGeometry, placementEdit, regionEdit)
        : undefined;
  if (patchedRegions === undefined) return undefined;
  for (const node of gone) TARGETS.delete(BigInt(node));
  return {
    ...core,
    ...patchNativeTargets(core, sources, nativeGeometry, targets, [...lost, ...joined]),
    targets: artifacts.targets,
    hitRegionSource: artifacts.hitRegions,
    focusScopes: artifacts.focusScopes,
    placements: placementsOf(geometry),
    geometryHitRegions: geometry.hitRegions,
    bindings,
    boundPlacements: placements,
    boundHitRegions: nativeGeometry.hitRegions,
    nativeHitRegions: patchedRegions,
  };
}

/**
 * The nodes of the targets an edit took out for good. `undefined` when a replaced one changed what
 * its hit regions show, or when a node names two targets.
 */
function goneTargets(
  before: EvidenceCore["targets"],
  after: EvidenceCore["targets"],
  edit: ListEdit,
): readonly string[] | undefined {
  const byNode = targetsByNode(after);
  if (byNode.size !== after.length) return undefined;
  const gone: string[] = [];
  for (const position of edit.gone) {
    const was = before[position];
    if (was === undefined) continue;
    const node = was.nodeId.toString(10);
    const now = byNode.get(node);
    if (now === undefined) gone.push(node);
    else if (
      now.layer !== was.layer ||
      now.pointerEvents !== was.pointerEvents ||
      now.disabled !== was.disabled
    ) {
      return undefined;
    }
  }
  return gone;
}

/** The native targets after `edit`, with those of `nodes`, whose placements came or went, anew. */
function patchNativeTargets(
  core: EvidenceCore,
  { commit, artifacts }: EvidenceSources,
  nativeGeometry: NativeInteractionGeometry,
  edit: ListEdit,
  nodes: readonly string[],
): Pick<EvidenceCore, "nativeTargets" | "unplaced"> {
  const byNode = targetsByNode(artifacts.targets);
  const edited = new Set(edit.fresh);
  const again = [...new Set(nodes)]
    .flatMap((node) => byNode.positionOf(node) ?? [])
    .filter((position) => !edited.has(position))
    .toSorted((a, b) => a - b);
  const gone = merged(edit.gone, carried(again, edit.fresh, edit.gone));
  const fresh = merged(edit.fresh, again);
  const isPlaced = (position: number): boolean => {
    const entry = artifacts.targets[position];
    return entry !== undefined && hasNativePlacement(nativeGeometry, entry.nodeId);
  };
  const lost = new Set(gone);
  const unplacedBefore = new Set(core.unplaced);
  const unplaced = merged(
    carried(
      core.unplaced.filter((position) => !lost.has(position)),
      gone,
      fresh,
    ),
    fresh.filter((position) => !isPlaced(position)),
  );
  const placed = fresh.filter(isPlaced);
  return {
    unplaced,
    nativeTargets: patchedArray(
      core.nativeTargets,
      {
        gone: carried(
          gone.filter((position) => !unplacedBefore.has(position)),
          core.unplaced,
          [],
        ),
        fresh: carried(placed, unplaced, []),
      },
      placed.flatMap((position) => {
        const entry = artifacts.targets[position];
        return entry === undefined ? [] : target(commit, entry.nodeId, nativeGeometry);
      }),
    ),
  };
}

/** Without semantic hit regions, each region of the geometry has one of its own. */
function patchGeometryRegions(
  core: EvidenceCore,
  { commit, artifacts }: EvidenceSources,
  nativeGeometry: NativeInteractionGeometry,
  edit: ListEdit,
): readonly NativeInteractionHitRegion[] | undefined {
  if (core.nativeHitRegions.length !== core.boundHitRegions?.length) return undefined;
  return patchedArray(
    core.nativeHitRegions,
    edit,
    edit.fresh.flatMap((position) => {
      const region = nativeGeometry.hitRegions[position];
      return region === undefined
        ? []
        : nativeHitRegionForGeometry(commit, artifacts, nativeGeometry, region, core.session);
    }),
  );
}

/** Each semantic hit region builds one region, from the geometry of its target and owner nodes. */
function patchArtifactRegions(
  core: EvidenceCore,
  { commit, artifacts }: EvidenceSources,
  nativeGeometry: NativeInteractionGeometry,
  placementEdit: ListEdit,
  regionEdit: ListEdit,
): readonly NativeInteractionHitRegion[] | undefined {
  const regions = artifacts.hitRegions;
  if (core.nativeHitRegions.length !== regions.length || !isInPlace(regionEdit)) return undefined;
  const byNode = artifactRegionPositions(regions);
  const nodes = [
    ...placementEdit.fresh.map((at) => placementsOf(nativeGeometry).identityAt(at)?.node),
    ...regionEdit.fresh.map((at) => nativeGeometry.hitRegions[at]?.target.node),
  ];
  const changed = [
    ...new Set(nodes.flatMap((node) => (node === undefined ? [] : (byNode.get(node) ?? [])))),
  ].toSorted((a, b) => a - b);
  if (changed.length > MAX_PATCHED_ENTRIES) return undefined;
  const built = changed.map((position) => {
    const region = regions[position];
    return region === undefined ? [] : nativeHitRegionForArtifact(commit, region, nativeGeometry);
  });
  return built.every((entries) => entries.length === 1)
    ? patchedArray(core.nativeHitRegions, { gone: changed, fresh: changed }, built.flat())
    : undefined;
}

function nativeHitRegions(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  nativeGeometry: NativeInteractionGeometry | undefined,
): readonly NativeInteractionHitRegion[] {
  if (nativeGeometry === undefined || artifacts.hitRegions.length > 0) {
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
  const nativeHitRegion =
    nativeGeometry === undefined
      ? undefined
      : hitRegionsByNode(nativeGeometry.hitRegions).get(region.targetId.toString(10));
  if (nativeGeometry !== undefined && nativeHitRegion === undefined) {
    throw new Error(
      `native geometry is missing hit region for target ${region.targetId.toString(10)}`,
    );
  }
  const values = nativeHitRegionValues(region, nativeHitRegion);
  return [
    Object.freeze({
      target: nativeTarget,
      owner: nativeOwner,
      ...values,
      layer: region.layer,
      paintOrder: nativeHitRegion?.paintOrder ?? region.paintOrder,
      visible: nativeHitRegion?.visible ?? region.visible,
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
  nativeHitRegion: NativeGeometryHitRegion | undefined,
): Pick<NativeInteractionHitRegion, "rect" | "clipRect" | "ownerSpan" | "parts" | "scrollOffset"> {
  const { rect, clipRect, ownerSpan, parts } = nativeHitRegion ?? region;
  const scrollOffset =
    nativeHitRegion === undefined
      ? region.scrollOffset
      : { column: nativeHitRegion.scrollOffset.columns, row: nativeHitRegion.scrollOffset.rows };
  return {
    rect: Object.freeze({ ...rect }),
    ...(clipRect === undefined ? {} : { clipRect }),
    ...(ownerSpan === undefined ? {} : { ownerSpan }),
    ...(parts === undefined ? {} : { parts }),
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

// Memoized on the placements' generations, not their records: a moved or rebound placement
// yields the same targets.
function nativeHitRegionForGeometry(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
  nativeGeometry: NativeInteractionGeometry,
  region: NativeGeometryHitRegion,
  session: bigint,
): NativeInteractionHitRegion {
  const placements = placementsByNode(placementsOf(nativeGeometry));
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
    ...(region.parts === undefined ? {} : { parts: region.parts }),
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
  return geometry === undefined || placementFor(geometry, node) !== undefined;
}
