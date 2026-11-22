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
} from "./host/index.ts";
import { incrementalIndex } from "./host/incremental-index.ts";
import { MAX_NATIVE_INPUT_ADMISSIONS } from "./host/native-input-publication-private.ts";

export { MAX_NATIVE_INPUT_ADMISSIONS };

const MAX_NATIVE_TARGET_BINDINGS = 65_536;

const bindingsByNative = incrementalIndex(
  (binding: NativeTargetBinding) => binding.nativeNode,
  (binding) => binding,
  true,
);
const bindingsByPublic = incrementalIndex(
  (binding: NativeTargetBinding) => binding.publicNode,
  (binding) => binding,
  true,
);
const placementsByNativeNode = incrementalIndex(
  (placement: NativeGeometryPlacement) => placement.nativeNode,
  (placement) => placement,
  true,
);

function boundGeometry(
  geometry: NativeInteractionGeometry | undefined,
  bindings: readonly NativeTargetBinding[],
): NativeInteractionGeometry | undefined {
  if (geometry === undefined) return undefined;
  if (bindings.length > MAX_NATIVE_TARGET_BINDINGS) {
    throw new Error("native target binding map exceeds its bounded limit");
  }
  const byNative = bindingsByNative(bindings);
  if (byNative.size !== bindings.length || bindingsByPublic(bindings).size !== bindings.length) {
    throw new Error("native target binding map contains duplicate nodes");
  }
  const placementsByNative = placementsByNativeNode(geometry.placements);
  if (placementsByNative.size !== geometry.placements.length) {
    const seen = new Set<string>();
    for (const placement of geometry.placements) {
      if (seen.has(placement.nativeNode)) {
        throw new Error(`native geometry contains duplicate native node ${placement.nativeNode}`);
      }
      seen.add(placement.nativeNode);
    }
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

// The assembler keeps unchanged geometry objects identical across commits, so a bound entry is
// reused while the bindings it resolved stay the same.
interface BoundPlacementMemo {
  readonly node: string;
  readonly owner: string | null;
  readonly modalNode: string | undefined;
  readonly modalGeneration: string | undefined;
  readonly result: NativeGeometryPlacement;
}

const BOUND_PLACEMENTS = new WeakMap<NativeGeometryPlacement, BoundPlacementMemo>();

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
  const owner = ownerBinding?.publicNode ?? placement.owner;
  const modalBinding =
    placement.modalScope === undefined || placement.modalScope === null
      ? undefined
      : bindings.get(placement.modalScope.nativeNode);
  const modalNode = modalBinding?.publicNode;
  const modalGeneration = modalBinding?.generation;
  const known = BOUND_PLACEMENTS.get(placement);
  if (
    known !== undefined &&
    known.node === node &&
    known.owner === owner &&
    known.modalNode === modalNode &&
    known.modalGeneration === modalGeneration
  ) {
    return known.result;
  }
  const modalScope = boundOptionalGeometryScope(
    placement.modalScope,
    bindings,
    `placement ${placement.nativeNode} modal scope`,
  );
  // Bindings that rename nothing leave a frozen placement as its own bound form.
  if (
    node === placement.node &&
    owner === placement.owner &&
    modalScope === placement.modalScope &&
    Object.isFrozen(placement)
  ) {
    return placement;
  }
  const result = Object.freeze({
    ...placement,
    node,
    owner,
    ...(modalScope === undefined ? {} : { modalScope }),
  });
  BOUND_PLACEMENTS.set(placement, { node, owner, modalNode, modalGeneration, result });
  return result;
}

interface BoundHitRegionMemo {
  readonly targetPlacement: NativeGeometryPlacement;
  readonly ownerPlacement: NativeGeometryPlacement;
  readonly targetBinding: NativeTargetBinding | undefined;
  readonly ownerBinding: NativeTargetBinding | undefined;
  readonly modalBinding: NativeTargetBinding | undefined;
  readonly result: NativeGeometryHitRegion;
  /** The target/owner pair of `result`, the key duplicate regions are found by. */
  readonly key: string;
}

const BOUND_HIT_REGIONS = new WeakMap<NativeGeometryHitRegion, BoundHitRegionMemo>();

// A binding contributes its public node and generation; both are part of the reuse key.
const sameBinding = (
  left: NativeTargetBinding | undefined,
  right: NativeTargetBinding | undefined,
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.publicNode === right.publicNode &&
    left.generation === right.generation);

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
  const targetBinding = bindings.get(region.target.nativeNode);
  const ownerBinding = bindings.get(region.owner.nativeNode);
  const modalBinding =
    region.modalScope === undefined || region.modalScope === null
      ? undefined
      : bindings.get(region.modalScope.nativeNode);
  const known = BOUND_HIT_REGIONS.get(region);
  let result: NativeGeometryHitRegion;
  let key: string;
  if (
    known !== undefined &&
    known.targetPlacement === targetPlacement &&
    known.ownerPlacement === ownerPlacement &&
    sameBinding(known.targetBinding, targetBinding) &&
    sameBinding(known.ownerBinding, ownerBinding) &&
    sameBinding(known.modalBinding, modalBinding)
  ) {
    ({ result, key } = known);
  } else {
    result = bindHitRegion(region, index, bindings, targetPlacement, ownerPlacement);
    key = `${result.target.node}:${result.target.generation}/${result.owner.node}:${result.owner.generation}`;
    BOUND_HIT_REGIONS.set(region, {
      targetPlacement,
      ownerPlacement,
      targetBinding,
      ownerBinding,
      modalBinding,
      result,
      key,
    });
  }
  if (hitRegionKeys.has(key))
    throw new Error(`native geometry contains duplicate hit region ${key}`);
  hitRegionKeys.add(key);
  return result;
}

function bindHitRegion(
  region: NativeGeometryHitRegion,
  index: number,
  bindings: ReadonlyMap<string, NativeTargetBinding>,
  targetPlacement: NativeGeometryPlacement,
  ownerPlacement: NativeGeometryPlacement,
): NativeGeometryHitRegion {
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
  if (
    boundTarget === region.target &&
    owner === region.owner &&
    modalScope === region.modalScope &&
    Object.isFrozen(region)
  ) {
    return region;
  }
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
  return renamedTarget(geometryTarget, node);
}

/** `record` itself when it keeps its node and nothing can change it, else a frozen renamed copy. */
function renamedTarget(
  record: NativeGeometryHitRegion["target"],
  node: string,
): NativeGeometryHitRegion["target"] {
  return node === record.node && Object.isFrozen(record)
    ? record
    : Object.freeze({ ...record, node });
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
  return renamedTarget(geometryTarget, binding?.publicNode ?? geometryTarget.node);
}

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

/**
 * The same array, or the same records in the same order. A record stands for its content only once
 * nothing can change what evidence reads from it, which `fixed` decides.
 */
function sameRecords<Item extends object>(
  known: readonly Item[],
  next: readonly Item[],
  fixed: (record: Item) => boolean,
): boolean {
  if (known === next) return true;
  if (known.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    const record = next[index];
    if (record === undefined || record !== known[index] || !fixed(record)) return false;
  }
  return true;
}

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
  readonly targetPlacement: NativeGeometryPlacement;
  readonly ownerPlacement: NativeGeometryPlacement;
  readonly layer: NativeInteractionHitRegion["layer"];
  readonly pointerEvents: NativeInteractionHitRegion["pointerEvents"];
  readonly disabled: boolean;
  readonly result: NativeInteractionHitRegion;
}

const GEOMETRY_HIT_REGIONS = new WeakMap<NativeGeometryHitRegion, GeometryHitRegionMemo>();

// The region, its placements and the two semantic facts it reads fix the output; the assembler
// and the bound-geometry cache keep those objects identical while nothing about them changed.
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
    known.session === session &&
    known.targetPlacement === targetPlacement &&
    known.ownerPlacement === ownerPlacement &&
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
      targetPlacement,
      ownerPlacement,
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
