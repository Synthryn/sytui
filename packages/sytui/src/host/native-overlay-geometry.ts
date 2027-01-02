import type { NativeOverlayPlan } from "../jsx/index.ts";
import { patchStep } from "../runtime/array-patch.ts";
import { carried } from "../runtime/list-edit.ts";
import { paintOrderOf, paintRankOf, type StoredPlacement } from "./geometry-frames.ts";
import { NativeEvidenceMemory } from "./native-evidence-memory.ts";
import type {
  NativeGeometryTarget,
  NativeGeometryVisibleChildAnchor,
  NativeInteractionGeometry,
} from "./native-geometry-model.ts";
import {
  PlacementItems,
  carriedRuns,
  isStored,
  type PlacementIdentity,
  type PlacementRecord,
} from "./placement-items.ts";
import { geometryOf, placementsOf, regionsOf, type HitRegionRecord } from "./placement-list.ts";

type Binding =
  NativeOverlayPlan["bindings"] extends ReadonlyMap<string, infer Value> ? Value : never;

/** The entries of a commit with the overlays of `plan` in their places. */
export interface NormalizedOverlays {
  readonly plan: NativeOverlayPlan;
  readonly source: Entries;
  readonly result: Entries;
  /** The positions of `source` without a placement in `result`, in order. */
  readonly dropped: readonly number[];
}

interface Entries {
  readonly items: PlacementItems;
  readonly regions: readonly HitRegionRecord[];
}

/**
 * Swaps the natural placements of overlay sources for the solved ones. What an overlay shows stays
 * the same while the page behind it only scrolls.
 */
export function normalizeNativeOverlayGeometry(
  geometry: NativeInteractionGeometry,
  plan: NativeOverlayPlan,
  memory = new NativeEvidenceMemory(),
): NativeInteractionGeometry {
  const list = placementsOf(geometry);
  const source = { items: list.items, regions: regionsOf(geometry) };
  let last = memory.overlays;
  if (
    last?.plan !== plan ||
    last.source.items !== source.items ||
    last.source.regions !== source.regions
  ) {
    last = patchedEntries(last, source, plan) ?? normalizedEntries(source, plan);
    memory.overlays = last;
  }
  const { items, regions } = last.result;
  return geometryOf(geometry, list.with(items), regions);
}

/**
 * What `last` gives for placements that were replaced or moved since where they stand, all else as
 * it was. `undefined` when one is another than before in what the regions read of it.
 */
function patchedEntries(
  last: NormalizedOverlays | undefined,
  source: Entries,
  plan: NativeOverlayPlan,
): NormalizedOverlays | undefined {
  const step = patchStep(source.items);
  if (
    last === undefined ||
    step === undefined ||
    last.plan !== plan ||
    last.source.regions !== source.regions ||
    last.source.items !== step.base ||
    step.changed !== step.gone
  ) {
    return undefined;
  }
  const { dropped } = last;
  const replaced = new Map<number, PlacementRecord>();
  for (const position of step.changed) {
    const record = source.items.at(position);
    const before = last.source.items.identityAt(position);
    // An absolute copy takes an anchor from the node it shows, wherever that stands.
    if (record === undefined || before === undefined || !isStored(record)) return undefined;
    if (!sameForRegions(before, record)) return undefined;
    if (plan.retainedNativeNodes.has(record.nativeNode)) continue;
    const binding = plan.bindings.get(record.nativeNode);
    const [at = position] = carried([position], dropped, []);
    replaced.set(at, binding === undefined ? record : namedAsShown(record, binding, undefined));
  }
  const items = last.result.items.revised(carriedRuns(step.shifts, dropped), { replaced });
  return { plan, source, dropped, result: { items, regions: last.result.regions } };
}

/** Whether `after` names the same nodes and lies as high as `before`. */
const sameForRegions = (before: PlacementIdentity, after: StoredPlacement): boolean =>
  before.node === after.node &&
  before.generation === after.generation &&
  before.owner === after.owner &&
  before.nativeNode === after.nativeNode &&
  before.nativeOwner === after.nativeOwner &&
  before.isOverlay === after.isOverlay &&
  (before.backdrop ?? false) === (after.backdrop ?? false) &&
  before.modalScope?.nativeNode === after.modalScope?.nativeNode &&
  before.sourceOrder === after.sourceOrder &&
  "paintRank" in before &&
  before.paintRank === after.paintRank;

function normalizedEntries(source: Entries, plan: NativeOverlayPlan): NormalizedOverlays {
  const { items, regions } = source;
  const records = items.toArray();
  const shown = new Map<string, PlacementRecord>();
  for (const record of records) {
    if (!record.isOverlay) shown.set(record.nativeNode, record);
  }
  const placements = records
    .filter((record) => !plan.retainedNativeNodes.has(record.nativeNode))
    .map((record) => {
      const binding = plan.bindings.get(record.nativeNode);
      return binding === undefined
        ? record
        : namedAsShown(record, binding, shown.get(binding.nativeNode));
    });
  return {
    plan,
    source,
    dropped: records.flatMap(({ nativeNode }, position) =>
      plan.retainedNativeNodes.has(nativeNode) ? [position] : [],
    ),
    result: {
      items: PlacementItems.of(Object.freeze(placements)),
      regions: normalizedRegions(regions, records, placements, plan),
    },
  };
}

/** The copy `record` under the names of the node it shows, which `source` places in the page. */
function namedAsShown(
  record: PlacementRecord,
  binding: Binding,
  source: PlacementRecord | undefined,
): PlacementRecord {
  const names = {
    node: binding.semanticNode,
    nativeNode: binding.nativeNode,
    generation: binding.generation,
    owner: binding.semanticOwner,
    nativeOwner: binding.nativeOwner,
  };
  if (isStored(record)) {
    return Object.freeze({ ...record, ...names, named: record.nativeNode });
  }
  const anchor = source === undefined ? undefined : anchorOf(source);
  return Object.freeze({
    ...record,
    ...names,
    ...(anchor === undefined ? {} : { visibleChildAnchor: anchor }),
  });
}

const anchorOf = (record: PlacementRecord): NativeGeometryVisibleChildAnchor | undefined =>
  isStored(record) ? undefined : (record.visibleChildAnchor ?? undefined);

function normalizedRegions(
  regions: readonly HitRegionRecord[],
  sources: readonly PlacementRecord[],
  placements: readonly PlacementRecord[],
  plan: NativeOverlayPlan,
): readonly HitRegionRecord[] {
  const projections = new Map<string, PlacementRecord>();
  for (const placement of sources) {
    if (
      placement.isOverlay &&
      placement.nativeOwner !== null &&
      plan.bindings.has(placement.nativeNode)
    ) {
      projections.set(placement.nativeOwner, placement);
    }
  }
  const byNode = new Map(placements.map((placement) => [placement.node, placement] as const));
  const projected = new Set<string>();
  return Object.freeze(
    regions.flatMap((region) => {
      const nativeTarget = region.target.nativeNode;
      const projection = projections.get(nativeTarget);
      const binding =
        projection === undefined ? undefined : plan.bindings.get(projection.nativeNode);
      if (projection === undefined || binding === undefined) {
        return plan.retainedNativeNodes.has(nativeTarget) ? [] : [region];
      }
      // The retained source of a projection can publish the same target/owner key; only one
      // region per projection survives, and the others differ at most in paint order.
      if (!isProjectionRegion(region, projection) || projected.has(nativeTarget)) return [];
      const target = byNode.get(binding.semanticNode);
      const owner = binding.semanticOwner === null ? target : byNode.get(binding.semanticOwner);
      if (target === undefined || owner === undefined) return [];
      projected.add(nativeTarget);
      return [projectionRegion(region, binding, target, owner)];
    }),
  );
}

/** The `region` of a projection under the names of what it shows, owned by `owner`. */
function projectionRegion(
  region: HitRegionRecord,
  binding: Binding,
  shown: PlacementRecord,
  owner: PlacementRecord,
): HitRegionRecord {
  const names = {
    target: Object.freeze<NativeGeometryTarget>({
      node: binding.semanticNode,
      generation: binding.generation,
      nativeNode: binding.nativeNode,
    }),
    owner: Object.freeze<NativeGeometryTarget>({
      node: binding.semanticOwner ?? binding.semanticNode,
      generation: owner.generation,
      nativeNode: owner.nativeNode,
    }),
    paintOrder: paintOrderOf(
      isStored(shown) ? shown.paintRank : paintRankOf(region.paintOrder),
      shown.sourceOrder,
    ),
  };
  if ("place" in region) {
    const named = isStored(owner) ? owner.named : undefined;
    const place = { placement: region.place.placement, owner: named ?? owner.nativeNode };
    return Object.freeze({ ...region, ...names, place: Object.freeze(place) });
  }
  const ownerSpan = isStored(owner) ? region.ownerSpan : owner.clippedRect;
  return Object.freeze({ ...region, ...names, ownerSpan });
}

/** Whether `region` is the one native publishes for the overlay placement `projection`. */
function isProjectionRegion(region: HitRegionRecord, projection: PlacementIdentity): boolean {
  return (
    region.owner.nativeNode === region.target.nativeNode &&
    (region.backdrop ?? false) === (projection.backdrop ?? false) &&
    (projection.modalScope === undefined ||
      projection.modalScope === null ||
      region.modalScope?.nativeNode === projection.modalScope.nativeNode)
  );
}
