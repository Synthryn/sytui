import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeGeometryTarget,
  NativeInteractionGeometry,
  NativeTargetBinding,
} from "./host/index.ts";
import { patchShifts } from "./runtime/array-patch.ts";
import { isInPlace, listEdit, patchedArray, type ListEdit } from "./runtime/list-edit.ts";
import {
  PlacementList,
  geometryOf,
  placementsOf,
  type PlacementIdentity,
} from "./host/placement-list.ts";
import { incrementalIndex, positionIndex, type PositionIndex } from "./host/incremental-index.ts";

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
const placementsByNativeNode = positionIndex(
  (placements: PlacementList, position) => placements.identityAt(position),
  (placement) => placement.nativeNode,
  true,
);

export const placementsByNode = positionIndex(
  (placements: PlacementList, position) => placements.identityAt(position),
  (placement) => placement.node,
  true,
);
const boundRegionsByKey = incrementalIndex(
  (region: NativeGeometryHitRegion) => hitRegionKey(region),
  (region) => region,
  true,
);

/** The most entries a patch may replace before deriving again from scratch costs less. */
export const MAX_PATCHED_ENTRIES = 1024;

export const isPatch = (edit: ListEdit | undefined): edit is ListEdit =>
  edit !== undefined && Math.max(edit.gone.length, edit.fresh.length) <= MAX_PATCHED_ENTRIES;

interface BoundMemo {
  readonly bindings: readonly NativeTargetBinding[];
  readonly placements: PlacementList;
  readonly hitRegions: readonly NativeGeometryHitRegion[] | undefined;
  readonly bound: NativeInteractionGeometry;
}

// The next commit that replaced only a few entries of this binds only those.
let lastBound: BoundMemo | undefined;

/** A placement keeps the identity everything else resolves it by. */
export const sameFixedPlacement = (before: PlacementIdentity, after: PlacementIdentity): boolean =>
  before.nativeNode === after.nativeNode &&
  before.node === after.node &&
  before.generation === after.generation;

/**
 * The nodes, by `keyOf`, of the placements an edit took out of `base` that `index`, of the later
 * list, does not hold as the same node and generation: what reads them by identity reads anew.
 */
export function lostPlacements(
  base: PlacementList,
  { gone }: ListEdit,
  index: PositionIndex<PlacementIdentity, string>,
  keyOf: (placement: PlacementIdentity) => string,
): ReadonlySet<string> {
  const lost = new Set<string>();
  for (const position of gone) {
    const before = base.identityAt(position);
    if (before === undefined) continue;
    const after = index.get(keyOf(before));
    if (after === undefined || !sameFixedPlacement(before, after)) lost.add(keyOf(before));
  }
  return lost;
}

const namesLost = (region: NativeGeometryHitRegion, lost: ReadonlySet<string>): boolean =>
  lost.has(region.target.nativeNode) ||
  lost.has(region.owner.nativeNode) ||
  (region.modalScope !== undefined &&
    region.modalScope !== null &&
    lost.has(region.modalScope.nativeNode));

/**
 * Whether a binding that came, went or changed belongs to a placement that was there before: it may
 * then rename others, which an edit of the placements does not name.
 */
function rebindsPlacements(
  last: BoundMemo,
  bindings: readonly NativeTargetBinding[],
  { gone, fresh }: ListEdit,
  isNew: (nativeNode: string) => boolean,
): boolean {
  const byNative = bindingsByNative(bindings);
  const changed = new Set(fresh.flatMap((position) => bindings[position]?.nativeNode ?? []));
  for (const position of gone) {
    const before = last.bindings[position];
    if (before === undefined) continue;
    if (sameBinding(before, byNative.get(before.nativeNode))) changed.delete(before.nativeNode);
    else changed.add(before.nativeNode);
  }
  return [...changed].some((nativeNode) => !isNew(nativeNode));
}

interface BoundEdits {
  readonly bindings: ListEdit;
  readonly placements: ListEdit;
  readonly regions: ListEdit;
}

function boundEdits(
  last: BoundMemo,
  geometry: NativeInteractionGeometry,
  bindings: readonly NativeTargetBinding[],
): BoundEdits | undefined {
  const placements = placementsOf(geometry);
  const renames = fixedEdit(last.bindings, bindings, Object.isFrozen);
  // A placement that only moved keeps its binding, and only a patch of exactly the last list
  // names its moves.
  const moved = patchShifts(placements, last.placements) !== undefined;
  const replaced = listEdit(placements, last.placements, moved);
  const regions = last.hitRegions && listEdit(geometry.hitRegions, last.hitRegions);
  return isPatch(renames) && isPatch(replaced) && isPatch(regions)
    ? { bindings: renames, placements: replaced, regions }
    : undefined;
}

/**
 * The bound form of `geometry` when it replaced, added or removed few entries of the last bound
 * geometry: the new ones are bound and the rest of the last result is kept. `undefined` when what
 * is kept may read one that changed, or when the whole geometry has to be refused.
 */
function patchBoundGeometry(
  geometry: NativeInteractionGeometry,
  bindings: readonly NativeTargetBinding[],
): NativeInteractionGeometry | undefined {
  const last = lastBound;
  if (last === undefined) return undefined;
  const edits = boundEdits(last, geometry, bindings);
  if (edits === undefined) return undefined;
  const byNative = bindingsByNative(bindings);
  if (byNative.size !== bindings.length || bindingsByPublic(bindings).size !== bindings.length) {
    return undefined;
  }
  const placements = placementsOf(geometry);
  const placed = placementsByNativeNode(placements);
  if (placed.size !== placements.length) return undefined;
  const before = new Set(
    edits.placements.gone.map((position) => last.placements.identityAt(position)?.nativeNode),
  );
  const fresh = edits.placements.fresh.flatMap((position) => placements.at(position) ?? []);
  const added = new Set(
    fresh.map(({ nativeNode }) => nativeNode).filter((nativeNode) => !before.has(nativeNode)),
  );
  const lost = lostPlacements(
    last.placements,
    edits.placements,
    placed,
    ({ nativeNode }) => nativeNode,
  );
  if (
    rebindsPlacements(
      last,
      bindings,
      edits.bindings,
      (node) => added.has(node) || lost.has(node),
    ) ||
    (lost.size > 0 && geometry.hitRegions.some((region) => namesLost(region, lost)))
  ) {
    return undefined;
  }
  const boundPlacements = patchBoundPlacements(
    last,
    placements,
    edits.placements,
    fresh.map((placement) => boundGeometryPlacement(placement, byNative)),
    added.size + lost.size > 0,
  );
  if (boundPlacements === undefined) return undefined;
  const rebound = edits.regions.fresh.flatMap((position) => {
    const region = geometry.hitRegions[position];
    return region === undefined ? [] : boundGeometryHitRegion(region, position, byNative, placed);
  });
  const hitRegions = patchedArray(last.bound.hitRegions, edits.regions, rebound);
  if (boundRegionsByKey(hitRegions).size !== hitRegions.length) return undefined;
  const bound = geometryOf(geometry, boundPlacements, hitRegions);
  lastBound = { bindings, placements, hitRegions: geometry.hitRegions, bound };
  return bound;
}

/** The bound form of `placements`, whose entries at the fresh positions of `edit` bind to `rebound`. */
function patchBoundPlacements(
  last: BoundMemo,
  placements: PlacementList,
  edit: ListEdit,
  rebound: readonly NativeGeometryPlacement[],
  otherNodes: boolean,
): PlacementList | undefined {
  const lastPlacements = placementsOf(last.bound);
  const renamed = rebound.some((bound, at) => bound !== placements.at(edit.fresh[at] ?? -1));
  // Bindings that rename nothing leave the list as its own bound form.
  if (lastPlacements === last.placements && !renamed) {
    return !otherNodes || placementsByNode(placements).size === placements.length
      ? placements
      : undefined;
  }
  // A list that renames is patched in place only.
  if (otherNodes || !isInPlace(edit)) return undefined;
  const moves = patchShifts(placements, last.placements) ?? [];
  return edit.fresh.length === 0 && moves.length === 0
    ? lastPlacements
    : lastPlacements.revised(moves, {
        replaced: new Map(rebound.map((bound, at) => [edit.fresh[at] ?? -1, bound])),
      });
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
  const placements = placementsOf(geometry);
  lastBound = { bindings, placements, hitRegions: geometry.hitRegions, bound };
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
  const placementsByNative = placementsByNativeNode(placementsOf(geometry));
  if (placementsByNative.size !== geometry.placements.length) {
    throw new Error(
      `native geometry contains duplicate native node ${repeated(geometry.placements, (entry) => entry.nativeNode)}`,
    );
  }
  let renamed = false;
  const placements = geometry.placements.map((placement) => {
    const bound = boundGeometryPlacement(placement, byNative);
    renamed ||= bound !== placement;
    return bound;
  });
  const boundPlacements = renamed
    ? PlacementList.of(Object.freeze(placements))
    : placementsOf(geometry);
  if (placementsByNode(boundPlacements).size !== placements.length) {
    throw new Error(
      `native geometry contains duplicate node ${repeated(placements, (entry) => entry.node)}`,
    );
  }
  const hitRegions = Object.freeze(
    geometry.hitRegions.map((region, index) =>
      boundGeometryHitRegion(region, index, byNative, placementsByNative),
    ),
  );
  if (boundRegionsByKey(hitRegions).size !== hitRegions.length) {
    throw new Error(
      `native geometry contains duplicate hit region ${repeated(hitRegions, hitRegionKey)}`,
    );
  }
  return geometryOf(geometry, boundPlacements, hitRegions);
}

/** The first key two of `entries` share. */
function repeated<Entry>(entries: readonly Entry[], keyOf: (entry: Entry) => string): string {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = keyOf(entry);
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return "";
}

// The assembler keeps unchanged geometry objects identical across commits.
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
): NativeGeometryPlacement {
  const binding = bindings.get(placement.nativeNode);
  if (binding !== undefined && binding.generation !== placement.generation) {
    throw new Error(`native target binding generation mismatch for ${placement.nativeNode}`);
  }
  const node = binding?.publicNode ?? placement.node;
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
  /** Compared by identity fields: a placement that moved binds its regions as before. */
  readonly targetPlacement: PlacementIdentity;
  readonly ownerPlacement: PlacementIdentity;
  readonly targetBinding: NativeTargetBinding | undefined;
  readonly ownerBinding: NativeTargetBinding | undefined;
  readonly modalBinding: NativeTargetBinding | undefined;
  readonly result: NativeGeometryHitRegion;
}

const BOUND_HIT_REGIONS = new WeakMap<NativeGeometryHitRegion, BoundHitRegionMemo>();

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
  placements: PositionIndex<PlacementIdentity, string>,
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
  if (
    known !== undefined &&
    sameFixedPlacement(known.targetPlacement, targetPlacement) &&
    sameFixedPlacement(known.ownerPlacement, ownerPlacement) &&
    sameBinding(known.targetBinding, targetBinding) &&
    sameBinding(known.ownerBinding, ownerBinding) &&
    sameBinding(known.modalBinding, modalBinding)
  ) {
    return known.result;
  }
  const result = bindHitRegion(region, index, bindings, targetPlacement, ownerPlacement);
  BOUND_HIT_REGIONS.set(region, {
    targetPlacement,
    ownerPlacement,
    targetBinding,
    ownerBinding,
    modalBinding,
    result,
  });
  return result;
}

function bindHitRegion(
  region: NativeGeometryHitRegion,
  index: number,
  bindings: ReadonlyMap<string, NativeTargetBinding>,
  targetPlacement: PlacementIdentity,
  ownerPlacement: PlacementIdentity,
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
  const binding = bindings.get(scope.nativeNode);
  if (binding !== undefined && binding.generation !== scope.generation) {
    throw new Error(`native target binding generation mismatch for ${label}`);
  }
  return renamedTarget(scope, binding?.publicNode ?? scope.node);
}

function boundGeometryTarget(
  geometryTarget: NativeGeometryHitRegion["target"],
  placement: PlacementIdentity,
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

/**
 * The edit from `known` to `next`. A record stands for its content only once nothing can change
 * what evidence reads from it, which `fixed` decides: a list with one that may change is unknown.
 */
export function fixedEdit<Item extends object>(
  known: readonly Item[],
  next: readonly Item[],
  fixed: (record: Item) => boolean,
): ListEdit | undefined {
  const edit = listEdit(next, known);
  return edit !== undefined && (next === known || (known.every(fixed) && next.every(fixed)))
    ? edit
    : undefined;
}
