import type { NativeOverlayPlan } from "../jsx/index.ts";
import { paintOrderOf, paintRankOf } from "./geometry-frames.ts";
import type {
  NativeGeometryTarget,
  NativeGeometryVisibleChildAnchor,
  NativeInteractionGeometry,
} from "./native-geometry-model.ts";
import {
  PlacementItems,
  isStored,
  type PlacementIdentity,
  type PlacementRecord,
} from "./placement-items.ts";
import { geometryOf, placementsOf, regionsOf, type HitRegionRecord } from "./placement-list.ts";

type Binding =
  NativeOverlayPlan["bindings"] extends ReadonlyMap<string, infer Value> ? Value : never;

interface Normalized {
  readonly plan: NativeOverlayPlan;
  readonly source: Entries;
  readonly result: Entries;
}

interface Entries {
  readonly items: PlacementItems;
  readonly regions: readonly HitRegionRecord[];
}

// What an overlay shows stays the same while the page behind it only scrolls.
let last: Normalized | undefined;

/** Swaps the natural placements of overlay sources for the solved ones. */
export function normalizeNativeOverlayGeometry(
  geometry: NativeInteractionGeometry,
  plan: NativeOverlayPlan,
): NativeInteractionGeometry {
  const list = placementsOf(geometry);
  const source = { items: list.items, regions: regionsOf(geometry) };
  if (
    last?.plan !== plan ||
    last.source.items !== source.items ||
    last.source.regions !== source.regions
  ) {
    last = { plan, source, result: normalizedEntries(source, plan) };
  }
  const { items, regions } = last.result;
  return geometryOf(geometry, list.with(items), regions);
}

function normalizedEntries({ items, regions }: Entries, plan: NativeOverlayPlan): Entries {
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
    items: PlacementItems.of(Object.freeze(placements)),
    regions: normalizedRegions(regions, records, placements, plan),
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
