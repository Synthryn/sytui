import { isRecord } from "../runtime/guards.ts";
import { positionIndex } from "../runtime/incremental-index.ts";
import { patchedArray, revisionEdit, sameEntries } from "../runtime/list-edit.ts";
import { CommitPlaces } from "./commit-places.ts";
import { GeometryFrames, type GeometryFrameStep, type GeometryView } from "./geometry-frames.ts";
import {
  MAX_NATIVE_GEOMETRY_HIT_REGIONS,
  MAX_NATIVE_GEOMETRY_PLACEMENTS,
  nativeGeometryEnvelope,
  parseNativeGeometry,
  type NativeGeometryFailure,
} from "./native-geometry.ts";
import type { NativeInteractionGeometry } from "./native-geometry-model.ts";
import { unpackNativeGeometry } from "./native-geometry-packed.ts";
import { validateNativeGeometryVisibleChildAnchors } from "./native-geometry-visible-anchor.ts";
import {
  PlacementItems,
  placedByNativeNode,
  placedByNode,
  portsByFrame,
  type PlacementIdentity,
  type PlacementRecord,
} from "./placement-items.ts";
import { PlacementList, geometryOf, placementsOf, type HitRegionRecord } from "./placement-list.ts";

type Packed = ReturnType<typeof unpackNativeGeometry>;

function hitRegionKey(region: HitRegionRecord): string {
  return `${region.target.nativeNode}/${region.owner.nativeNode}`;
}

function sameGeometryData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (left instanceof Uint8Array || right instanceof Uint8Array) {
    return (
      left instanceof Uint8Array &&
      right instanceof Uint8Array &&
      left.length === right.length &&
      left.every((byte, index) => byte === right[index])
    );
  }
  // Decoded records are plain objects: `in` walks their own keys without allocating a key list.
  let unmatched = 0;
  for (const key in left) {
    if (
      !Object.hasOwn(right, key) ||
      !sameGeometryData(Reflect.get(left, key), Reflect.get(right, key))
    ) {
      return false;
    }
    unmatched += 1;
  }
  for (const key in right) if (Object.hasOwn(right, key)) unmatched -= 1;
  return unmatched === 0;
}

/**
 * `next` with each entry replaced by the retained record that holds the same data, so everything
 * memoized per record downstream holds across a full snapshot as it does across a delta. The
 * retained list itself is returned when the snapshot repeats it entry for entry.
 */
function retainEqual<Entry>(
  next: readonly Entry[],
  retained: readonly Entry[] | undefined,
  find: (entry: Entry) => Entry | undefined,
): readonly Entry[] {
  let kept = 0;
  let repeats = retained?.length === next.length;
  const merged = next.map((entry, index) => {
    const known = find(entry);
    const chosen = known !== undefined && sameGeometryData(known, entry) ? known : entry;
    if (chosen !== entry) kept += 1;
    if (chosen !== retained?.[index]) repeats = false;
    return chosen;
  });
  if (repeats && retained !== undefined) return retained;
  return kept === 0 ? next : Object.freeze(merged);
}

/** Whether nothing shows in `next` that `known` does not show in the same way. */
const sameView = (known: GeometryView, next: GeometryView): boolean =>
  sameEntries(known.inView, next.inView) &&
  sameGeometryData([...known.parts], [...next.parts]) &&
  sameGeometryData([...known.halfRows], [...next.halfRows]);

/** Whether `step` leaves every frame of `frames` as it is, what shows in them and the font's cell. */
const keepsFrames = (frames: GeometryFrames, step: GeometryFrameStep): boolean =>
  [...step.changed].every(([number, frame]) => sameGeometryData(frames.frame(number), frame)) &&
  step.frameCount === frames.count &&
  sameGeometryData(step.units, frames.units) &&
  sameGeometryData(step.cell, frames.cell) &&
  sameView(frames.view, step.view);

const NOTHING = PlacementList.of(Object.freeze([]));

/**
 * Rebuilds full geometry from the event drain's packed entries (a delta or a snapshot). Every
 * drained witness must pass through `apply` in order; after a throw native must drop its baseline.
 */
export class NativeGeometryAssembler {
  #primed = false;
  #list = NOTHING;
  #hitRegions: readonly HitRegionRecord[] = Object.freeze([]);
  readonly #regionPositions = positionIndex(
    (regions: readonly HitRegionRecord[], position) => regions[position],
    hitRegionKey,
    true,
  );

  reset(): void {
    this.#list = NOTHING;
    this.#hitRegions = Object.freeze([]);
    this.#primed = false;
  }

  apply(
    value: unknown,
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): NativeInteractionGeometry | null {
    try {
      return this.#apply(value, artifactPath, fail);
    } catch (cause: unknown) {
      this.reset();
      throw cause;
    }
  }

  #apply(
    value: unknown,
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): NativeInteractionGeometry | null {
    if (value === null || value === undefined) return null;
    const refuse = (message: string): Error => fail(message, artifactPath);
    if (!isRecord(value) || value.packed === undefined || value.packed === null) {
      // Read as a snapshot, an object-form delta would drop entries.
      if (isRecord(value) && value.delta === true) {
        throw refuse("the artifact returned a geometry delta without packed entries");
      }
      const full = parseNativeGeometry(value, artifactPath, fail);
      return full === null ? null : this.#loadObjects(full);
    }
    const packed = unpackNativeGeometry(value.packed, artifactPath, fail);
    const envelope = nativeGeometryEnvelope(value, artifactPath, fail);
    if (!packed.delta) this.#load(packed, refuse);
    else if (this.#primed) this.#patch(packed, refuse);
    else throw refuse("the artifact returned a geometry delta without a baseline");
    return geometryOf(envelope, this.#list, this.#hitRegions);
  }

  /** Placements read as objects stand nowhere but where they say: a delta has no frames to move. */
  #loadObjects(full: NativeInteractionGeometry): NativeInteractionGeometry {
    this.#primed = false;
    this.#list = placementsOf(full);
    this.#hitRegions = full.hitRegions;
    return full;
  }

  #load(packed: Packed, refuse: (message: string) => Error): void {
    const before = this.#list.places;
    const known = before.items;
    const placed = placedByNativeNode(known);
    const regions = this.#hitRegions;
    const regionsByKey = this.#regionPositions(regions);
    const records = retainEqual<PlacementRecord>(
      packed.placements,
      known.toArray(),
      ({ nativeNode }) => known.at(placed.positionOf(nativeNode) ?? -1),
    );
    this.#hitRegions = retainEqual<HitRegionRecord>(packed.hitRegions, regions, (region) =>
      regionsByKey.get(hitRegionKey(region)),
    );
    const items = records === known.toArray() ? known : PlacementItems.of(Object.freeze(records));
    refuseRepeats(items, refuse);
    const frames = keepsFrames(before.frames, packed.frames)
      ? before.frames
      : framesAfter(GeometryFrames.NONE, packed.frames, refuse);
    this.#place(new CommitPlaces(items, frames, before));
    this.#validateAnchors(undefined, refuse);
    refuseUnplaced(packed.hitRegions, this.#list.places, refuse);
    // A repeated key cannot be addressed by a delta; native never sends one for it.
    this.#primed = this.#regionPositions(this.#hitRegions).size === this.#hitRegions.length;
  }

  #patch(packed: Packed, refuse: (message: string) => Error): void {
    const before = this.#list.places;
    const items = patchedItems(before.items, packed, refuse);
    const frames = keepsFrames(before.frames, packed.frames)
      ? before.frames
      : framesAfter(before.frames, packed.frames, refuse);
    const after = new CommitPlaces(items, frames, before);
    if (this.#place(after)) {
      // An anchor reads its owner and its child. Inside a port only a placement of its own can move
      // one without the other, so a scroll leaves the anchors of all other ports as they were.
      this.#validateAnchors(items === before.items ? frames.changed : undefined, refuse);
    }
    this.#patchHitRegions(packed.hitRegions, packed.removedHitRegions, refuse);
  }

  /** Takes the places of a commit, unless they are those of the last one. */
  #place(places: CommitPlaces): boolean {
    if (places.sameAs(this.#list.places)) return false;
    this.#list = new PlacementList(places.items, places);
    return true;
  }

  /** Checks the anchors of the ports that opened `frames`, or of all. */
  #validateAnchors(
    frames: ReadonlySet<number> | undefined,
    refuse: (message: string) => Error,
  ): void {
    const { places } = this.#list;
    const ports = portsByFrame(places.items);
    const owners = [...(frames ?? ports.keys())].flatMap((frame) => {
      if (places.frames.frame(frame)?.visibleChildAnchor === undefined) return [];
      const record = places.items.at(ports.get(frame) ?? -1);
      return record === undefined ? [] : places.absolute(record);
    });
    validateNativeGeometryVisibleChildAnchors(
      owners,
      "",
      (message) => refuse(message),
      undefined,
      (nativeNode) => places.placement(nativeNode),
    );
  }

  /** Applies the hit regions of a delta: one that replaces another takes its place, a new one the end. */
  #patchHitRegions(
    changed: readonly HitRegionRecord[],
    removed: readonly string[],
    refuse: (message: string) => Error,
  ): void {
    if (changed.length === 0 && removed.length === 0) return;
    refuseUnplaced(changed, this.#list.places, refuse);
    const previous = this.#hitRegions;
    const revision = revisionOf(
      previous,
      this.#regionPositions(previous),
      { changed, removed, keyOf: hitRegionKey },
      (repeats, key) =>
        refuse(
          repeats
            ? `the artifact returned duplicate native hit region ${key}`
            : `the artifact removed unknown native hit region ${key}`,
        ),
    );
    if (
      previous.length - revision.removed.length + revision.added.length >
      MAX_NATIVE_GEOMETRY_HIT_REGIONS
    ) {
      throw refuse("the artifact returned too many native geometry hit regions");
    }
    const { edit, entries } = revisionEdit(previous.length, revision);
    this.#hitRegions = patchedArray(previous, edit, entries);
  }
}

function framesAfter(
  frames: GeometryFrames,
  step: GeometryFrameStep,
  refuse: (message: string) => Error,
): GeometryFrames {
  const next = frames.with(step);
  if (typeof next === "string") throw refuse(`the artifact returned frames that ${next}`);
  return next;
}

/** `items` after the placements of a delta, and the very same list when it brings none. */
function patchedItems(
  items: PlacementItems,
  { placements: changed, removedPlacements, shifts }: Packed,
  refuse: (message: string) => Error,
): PlacementItems {
  if (changed.length + removedPlacements.length + shifts.length === 0) return items;
  // A run past the end names a placement the baseline lacks.
  if (shifts.some(({ start, count }) => start + count > items.length)) {
    throw refuse("the artifact shifted placements past the end of the baseline");
  }
  const revision = revisionOf<PlacementRecord>(
    items,
    placedByNativeNode(items),
    { changed, removed: removedPlacements, keyOf: ({ nativeNode }) => nativeNode },
    (repeats, nativeNode) =>
      refuse(
        repeats
          ? `the artifact returned duplicate native geometry native node ${nativeNode}`
          : `the artifact removed unknown native geometry node ${nativeNode}`,
      ),
  );
  const next = items.revised(shifts, revision);
  if (next.length > MAX_NATIVE_GEOMETRY_PLACEMENTS) {
    throw refuse("the artifact returned too many native geometry placements");
  }
  refuseRepeats(next, refuse);
  return next;
}

/** What a delta does to a list: an entry whose key is known takes its place, any other the end. */
function revisionOf<Entry>(
  entries: { readonly length: number },
  known: { positionOf(key: string): number | undefined },
  delta: {
    readonly changed: readonly Entry[];
    readonly removed: readonly string[];
    readonly keyOf: (entry: Entry) => string;
  },
  refusal: (repeats: boolean, key: string) => Error,
): { readonly replaced: ReadonlyMap<number, Entry>; removed: number[]; added: Entry[] } {
  const gone = new Set<string>();
  const removed = delta.removed.map((key) => {
    const position = gone.has(key) ? undefined : known.positionOf(key);
    if (position === undefined) throw refusal(false, key);
    gone.add(key);
    return position;
  });
  const seen = new Set<string>();
  const replaced = new Map<number, Entry>();
  const added: Entry[] = [];
  for (const entry of delta.changed) {
    const key = delta.keyOf(entry);
    if (seen.has(key)) throw refusal(true, key);
    seen.add(key);
    const position = gone.has(key) ? undefined : known.positionOf(key);
    if (position === undefined) added.push(entry);
    else replaced.set(position, entry);
  }
  return { replaced, removed: removed.toSorted((a, b) => a - b), added };
}

/** Refuses hit regions of placements the commit does not hold: they would be nowhere. */
function refuseUnplaced(
  regions: readonly HitRegionRecord[],
  places: CommitPlaces,
  refuse: (message: string) => Error,
): void {
  for (const region of regions) {
    if (!("place" in region)) continue;
    const { placement, owner } = region.place;
    const missing = [placement, owner].find((node) => node !== null && !places.has(node));
    if (missing !== undefined) {
      throw refuse(`the artifact returned a native hit region of unknown placement ${missing}`);
    }
  }
}

/** Refuses placements of which two name the same node or native node. */
function refuseRepeats(items: PlacementItems, refuse: (message: string) => Error): void {
  const repeated = (keyOf: (placement: PlacementIdentity) => string): string | undefined => {
    const seen = new Set<string>();
    for (const placement of items.identities()) {
      if (seen.size === seen.add(keyOf(placement)).size) return keyOf(placement);
    }
    return undefined;
  };
  if (placedByNode(items).size !== items.length) {
    const node = repeated((placement) => placement.node);
    throw refuse(`the artifact returned duplicate native geometry node ${node}`);
  }
  if (placedByNativeNode(items).size !== items.length) {
    const nativeNode = repeated((placement) => placement.nativeNode);
    throw refuse(`the artifact returned duplicate native geometry native node ${nativeNode}`);
  }
}
