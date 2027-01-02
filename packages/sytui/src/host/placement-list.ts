import type { HitBox } from "../core/interaction-pointer.ts";
import type { Entries } from "../runtime/array-patch.ts";
import { CommitPlaces } from "./commit-places.ts";
import { GeometryFrames, type StoredHitRegion } from "./geometry-frames.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
} from "./native-geometry-model.ts";
import { PlacementItems, type PlacementIdentity } from "./placement-items.ts";

/** A hit region as it is kept: by its placements, or as the object it was read as. */
export type HitRegionRecord = StoredHitRegion | NativeGeometryHitRegion;

const ABSOLUTE = new WeakMap<PlacementItems, PlacementList>();

/**
 * The placements of one commit, absolute and in cells. Each is built when somebody reads it, from
 * the kept records and the frames of exactly this commit: a list that outlives its commit still
 * gives the positions of it, and never one that mixes two scroll offsets.
 */
export class PlacementList implements Entries<NativeGeometryPlacement> {
  /** What is kept of them: the same object for every commit that only scrolled. */
  readonly items: PlacementItems;
  readonly places: CommitPlaces;
  #array: readonly NativeGeometryPlacement[] | undefined;

  constructor(items: PlacementItems, places: CommitPlaces) {
    this.items = items;
    this.places = places;
  }

  /** The list of placements that were read as objects, the same one for the same array. */
  static of(placements: readonly NativeGeometryPlacement[]): PlacementList {
    const list = PlacementList.#absolute(PlacementItems.of(placements));
    list.#array ??= placements;
    return list;
  }

  /** The list of records that say themselves where they are: no commit makes another one of them. */
  static #absolute(items: PlacementItems): PlacementList {
    const known = ABSOLUTE.get(items);
    if (known !== undefined) return known;
    const list = new PlacementList(items, new CommitPlaces(items, GeometryFrames.NONE));
    ABSOLUTE.set(items, list);
    return list;
  }

  /** The placements `items` of the same commit: bound to other nodes, or without some. */
  with(items: PlacementItems): PlacementList {
    if (items === this.items) return this;
    return this.places.frames === GeometryFrames.NONE
      ? PlacementList.#absolute(items)
      : new PlacementList(items, this.places);
  }

  get length(): number {
    return this.items.length;
  }

  at(position: number): NativeGeometryPlacement | undefined {
    if (this.#array !== undefined) return this.#array[position];
    const record = this.items.at(position);
    return record === undefined ? undefined : this.places.absolute(record);
  }

  identityAt(position: number): PlacementIdentity | undefined {
    return this.items.identityAt(position);
  }

  /** Every placement in order, as one array: for who reads a whole commit, not for each frame. */
  toArray(): readonly NativeGeometryPlacement[] {
    this.#array ??= Object.freeze(
      this.items.toArray().map((record) => this.places.absolute(record)),
    );
    return this.#array;
  }

  /** Where `region` of this commit is. */
  boxOf(region: HitRegionRecord): HitBox {
    return "place" in region ? this.places.boxOf(region.place) : region;
  }
}

interface CommitRecords {
  readonly placements: PlacementList;
  readonly regions: readonly HitRegionRecord[];
}

const RECORDS = new WeakMap<object, CommitRecords>();

/**
 * The placements of `geometry`, without building those nobody reads. A geometry belongs to one
 * commit, and so does its list: a later scroll gives a new list and never changes this one.
 */
export function placementsOf(geometry: {
  readonly placements: readonly NativeGeometryPlacement[];
}): PlacementList;
export function placementsOf(
  geometry: { readonly placements: readonly NativeGeometryPlacement[] } | undefined,
): PlacementList | undefined;
export function placementsOf(
  geometry: { readonly placements: readonly NativeGeometryPlacement[] } | undefined,
): PlacementList | undefined {
  return geometry === undefined
    ? undefined
    : (RECORDS.get(geometry)?.placements ?? PlacementList.of(geometry.placements));
}

/**
 * The hit regions of `geometry` as they are kept, in the order of the commit. They do not say where
 * they are: the list of the same commit does, with `boxOf`.
 */
export function regionsOf(
  geometry: Pick<NativeInteractionGeometry, "hitRegions">,
): readonly HitRegionRecord[];
export function regionsOf(
  geometry: Pick<NativeInteractionGeometry, "hitRegions"> | undefined,
): readonly HitRegionRecord[] | undefined;
export function regionsOf(
  geometry: Pick<NativeInteractionGeometry, "hitRegions"> | undefined,
): readonly HitRegionRecord[] | undefined {
  return geometry === undefined
    ? undefined
    : (RECORDS.get(geometry)?.regions ?? geometry.hitRegions);
}

const NO_SCROLL = Object.freeze({ columns: 0, rows: 0 });

const readAsObjects = (
  regions: readonly HitRegionRecord[],
): regions is readonly NativeGeometryHitRegion[] => !regions.some((region) => "place" in region);

function absoluteRegions(
  regions: readonly HitRegionRecord[],
  places: CommitPlaces,
): readonly NativeGeometryHitRegion[] {
  return readAsObjects(regions)
    ? regions
    : Object.freeze(regions.map((region) => absoluteRegion(region, places)));
}

function absoluteRegion(record: HitRegionRecord, places: CommitPlaces): NativeGeometryHitRegion {
  if (!("place" in record)) return record;
  const { place, ...region } = record;
  const { rect, clipRect, ownerSpan, parts, visible } = places.boxOf(place);
  return Object.freeze({
    ...region,
    rect,
    clipRect: clipRect ?? null,
    ownerSpan: ownerSpan ?? null,
    ...(parts === undefined ? {} : { parts }),
    // Placements already stand where every scroll moved them.
    scrollOffset: NO_SCROLL,
    visible,
  });
}

/**
 * The geometry of `envelope` with these entries. Its `placements` and `hitRegions` are the absolute
 * ones of this commit, built when they are first read.
 */
export function geometryOf(
  envelope: Omit<NativeInteractionGeometry, "placements" | "hitRegions">,
  placements: PlacementList,
  regions: readonly HitRegionRecord[],
): NativeInteractionGeometry {
  const { geometryHash, witness, activeConditions } = envelope;
  let hitRegions: readonly NativeGeometryHitRegion[] | undefined;
  const geometry: NativeInteractionGeometry = Object.freeze({
    geometryHash,
    witness,
    ...(activeConditions === undefined ? {} : { activeConditions }),
    get placements() {
      return placements.toArray();
    },
    get hitRegions() {
      hitRegions ??= absoluteRegions(regions, placements.places);
      return hitRegions;
    },
  });
  RECORDS.set(geometry, { placements, regions });
  return geometry;
}
