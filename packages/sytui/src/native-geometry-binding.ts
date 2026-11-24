import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeGeometryTarget,
  NativeInteractionGeometry,
  NativeTargetBinding,
} from "./host/index.ts";
import {
  patchShifts,
  patchedPositions,
  recordArrayPatch,
  rewrittenPositions,
} from "./runtime/array-patch.ts";
import { shiftPlacement } from "./host/geometry-translation.ts";
import { incrementalIndex } from "./host/incremental-index.ts";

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

/** The most entries a patch may replace before deriving again from scratch costs less. */
export const MAX_PATCHED_ENTRIES = 1024;

interface BoundMemo {
  readonly bindings: readonly NativeTargetBinding[];
  readonly placements: readonly NativeGeometryPlacement[];
  readonly hitRegions: readonly NativeGeometryHitRegion[] | undefined;
  readonly bound: NativeInteractionGeometry;
}

// The bound form of the last geometry, so the next commit that replaced a few of its entries
// binds only those.
let lastBound: BoundMemo | undefined;

/**
 * The positions of `next` that replaced entries of `base` for which `same` holds, else undefined.
 * With `ignoreMoves`, entries that only moved whole are not reported.
 */
export function replacedBy<Entry extends object>(
  next: readonly Entry[] | undefined,
  base: readonly Entry[] | undefined,
  same: (before: Entry, after: Entry) => boolean,
  ignoreMoves = false,
): readonly number[] | undefined {
  if (next === undefined || base === undefined) return next === base ? [] : undefined;
  const positions = ignoreMoves ? rewrittenPositions(next, base) : patchedPositions(next, base);
  if (positions === undefined || positions.length > MAX_PATCHED_ENTRIES) return undefined;
  for (const position of positions) {
    const before = base[position];
    const after = next[position];
    if (before === undefined || after === undefined || !same(before, after)) return undefined;
  }
  return positions;
}

/** A placement keeps the identity everything else resolves it by. */
export const sameFixedPlacement = (
  before: NativeGeometryPlacement,
  after: NativeGeometryPlacement,
): boolean =>
  before.nativeNode === after.nativeNode &&
  before.node === after.node &&
  before.generation === after.generation;

export const sameHitRegionPair = (
  before: NativeGeometryHitRegion,
  after: NativeGeometryHitRegion,
): boolean =>
  before.target.nativeNode === after.target.nativeNode &&
  before.target.generation === after.target.generation &&
  before.owner.nativeNode === after.owner.nativeNode &&
  before.owner.generation === after.owner.generation;

/**
 * The bound form of `geometry` when it only replaced entries of the last bound geometry, keeping
 * their node, generation and key, under the same bindings; those entries are bound again and the
 * rest of the last result is kept. `undefined` when the geometry changed more than that.
 */
function patchBoundGeometry(
  geometry: NativeInteractionGeometry,
  bindings: readonly NativeTargetBinding[],
): NativeInteractionGeometry | undefined {
  const last = lastBound;
  if (last === undefined || !sameRecords(last.bindings, bindings, Object.isFrozen))
    return undefined;
  // Bound again from the last bound entry, a moved placement keeps its binding: its bound form
  // is that entry moved. Only a patch of exactly the last list names its moves.
  const moves = patchShifts(geometry.placements, last.placements) ?? [];
  const replacedPlacements = replacedBy(
    geometry.placements,
    last.placements,
    sameFixedPlacement,
    moves.length > 0,
  );
  const replacedRegions = replacedBy(geometry.hitRegions, last.hitRegions, sameHitRegionPair);
  if (replacedPlacements === undefined || replacedRegions === undefined) return undefined;
  const boundPlacements = last.bound.placements;
  const boundRegions = last.bound.hitRegions;
  const byNative = bindingsByNative(bindings);
  let placements = boundPlacements;
  if (replacedPlacements.length > 0 || moves.length > 0) {
    const patched = [...boundPlacements];
    for (const position of replacedPlacements) {
      const placement = geometry.placements[position];
      if (placement === undefined) return undefined;
      patched[position] = boundGeometryPlacement(placement, byNative, new Set());
    }
    for (const run of moves) {
      for (let position = run.start; position < run.start + run.count; position += 1) {
        const bound = boundPlacements[position];
        const raw = geometry.placements[position];
        if (bound === undefined || raw === undefined) return undefined;
        // Bindings that rename nothing leave the placement as its own bound form.
        patched[position] =
          bound === last.placements[position] ? raw : shiftPlacement(bound, run.columns, run.rows);
      }
    }
    placements = Object.freeze(patched);
    recordArrayPatch(placements, boundPlacements, replacedPlacements, moves);
  }
  let hitRegions = boundRegions;
  if (boundRegions !== undefined && replacedRegions.length > 0) {
    const placementsByNative = placementsByNativeNode(geometry.placements);
    const patched = [...boundRegions];
    for (const position of replacedRegions) {
      const region = geometry.hitRegions?.[position];
      const before = boundRegions[position];
      if (region === undefined || before === undefined) return undefined;
      const bound = boundGeometryHitRegion(
        region,
        position,
        byNative,
        placementsByNative,
        new Set(),
      );
      if (hitRegionKey(bound) !== hitRegionKey(before)) return undefined;
      patched[position] = bound;
    }
    hitRegions = Object.freeze(patched);
    recordArrayPatch(hitRegions, boundRegions, replacedRegions);
  }
  const bound = Object.freeze({
    ...geometry,
    placements,
    ...(hitRegions === undefined ? {} : { hitRegions }),
  });
  lastBound = { bindings, placements: geometry.placements, hitRegions: geometry.hitRegions, bound };
  return bound;
}

const hitRegionKey = (region: NativeGeometryHitRegion): string =>
  `${region.target.node}:${region.target.generation}/${region.owner.node}:${region.owner.generation}`;

export function boundGeometry(
  geometry: NativeInteractionGeometry | undefined,
  bindings: readonly NativeTargetBinding[],
): NativeInteractionGeometry | undefined {
  if (geometry === undefined) return undefined;
  const patched = patchBoundGeometry(geometry, bindings);
  if (patched !== undefined) return patched;
  const bound = bindGeometryFully(geometry, bindings);
  lastBound = { bindings, placements: geometry.placements, hitRegions: geometry.hitRegions, bound };
  return bound;
}

function bindGeometryFully(
  geometry: NativeInteractionGeometry,
  bindings: readonly NativeTargetBinding[],
): NativeInteractionGeometry {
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
    key = hitRegionKey(result);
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

/**
 * The same array, or the same records in the same order. A record stands for its content only once
 * nothing can change what evidence reads from it, which `fixed` decides.
 */
export function sameRecords<Item extends object>(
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
