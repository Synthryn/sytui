import {
  MAX_NATIVE_GEOMETRY_HIT_REGIONS,
  MAX_NATIVE_GEOMETRY_PLACEMENTS,
  nativeGeometryEnvelope,
  nativeGeometrySnapshot,
  parseNativeGeometry,
  type NativeGeometryFailure,
} from "./native-geometry.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
} from "./native-geometry-model.ts";
import { unpackNativeGeometry } from "./native-geometry-packed.ts";
import { PlacementList, geometryOf } from "./placement-list.ts";
import { recordArrayPatch } from "../runtime/array-patch.ts";
import { validateNativeGeometryVisibleChildAnchors } from "./native-geometry-visible-anchor.ts";
import { isRecord } from "../runtime/guards.ts";

type PackedPlacements = Pick<
  ReturnType<typeof unpackNativeGeometry>,
  "placements" | "removedPlacements" | "shifts"
>;

function hitRegionKey(region: NativeGeometryHitRegion): string {
  return `${region.target.nativeNode}/${region.owner.nativeNode}`;
}

/**
 * The list position each of `changed` replaces, or `undefined` when one is new to the list (so
 * the list grows) or two share a position.
 */
function replacedPositions(
  changed: readonly NativeGeometryHitRegion[],
  positions: ReadonlyMap<string, number>,
): number[] | undefined {
  const replaced: number[] = [];
  const seen = new Set<number>();
  for (const entry of changed) {
    const position = positions.get(hitRegionKey(entry));
    if (position === undefined || seen.has(position)) return undefined;
    seen.add(position);
    replaced.push(position);
  }
  return replaced;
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

/**
 * Rebuilds full geometry from the event drain's packed entries (a delta or a snapshot). Every
 * drained witness must pass through `apply` in order; after a throw native must drop its baseline.
 */
export class NativeGeometryAssembler {
  /** Each placement's native node by its node. */
  readonly #nodes = new Map<string, string>();
  readonly #hitRegions = new Map<string, NativeGeometryHitRegion>();
  #primed = false;
  #placements = PlacementList.of(Object.freeze([]));
  /** Where each native node sits in `#placements`. */
  #positions = new Map<string, number>();
  /** The positions in `#placements` that name a visible child. */
  readonly #anchored = new Set<number>();
  #hitRegionList: readonly NativeGeometryHitRegion[] = Object.freeze([]);
  /** Where each hit region key sits in its list; built when a patch first needs it. */
  #hitRegionPositions: Map<string, number> | undefined;

  reset(): void {
    this.#setPlacements(PlacementList.of(Object.freeze([])));
    this.#nodes.clear();
    this.#hitRegions.clear();
    this.#hitRegionList = Object.freeze([]);
    this.#hitRegionPositions = undefined;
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
    if (!isRecord(value) || value.packed === undefined || value.packed === null) {
      // Read as a snapshot, an object-form delta would drop entries.
      if (isRecord(value) && value.delta === true) {
        throw fail("the artifact returned a geometry delta without packed entries", artifactPath);
      }
      const full = parseNativeGeometry(value, artifactPath, fail);
      return full === null ? null : this.#load(full);
    }
    const packed = unpackNativeGeometry(value.packed, artifactPath, fail);
    const envelope = nativeGeometryEnvelope(value, artifactPath, fail);
    if (!packed.delta) {
      return this.#load(
        nativeGeometrySnapshot(envelope, packed.placements, packed.hitRegions, artifactPath, fail),
      );
    }
    if (!this.#primed) {
      throw fail("the artifact returned a geometry delta without a baseline", artifactPath);
    }
    if (packed.shifts.length > 0 && packed.removedPlacements.length > 0) {
      throw fail("the artifact shifted placements of a list it also removed from", artifactPath);
    }
    const hitRegions = packed.hitRegions;
    this.#patchPlacements(packed, artifactPath, fail);
    const hitRegionsChanged = this.#mergeHitRegions(
      hitRegions,
      packed.removedHitRegions,
      artifactPath,
      fail,
    );
    if (hitRegionsChanged) {
      this.#refreshHitRegions(hitRegions, packed.removedHitRegions);
    }
    return geometryOf(envelope, this.#placements, this.#hitRegionList);
  }

  #load(full: NativeInteractionGeometry): NativeInteractionGeometry {
    const placements = retainEqual(full.placements, this.#placements.toArray(), (placement) =>
      this.#find(placement.nativeNode),
    );
    const hitRegions = retainEqual(full.hitRegions, this.#hitRegionList, (region) =>
      this.#hitRegions.get(hitRegionKey(region)),
    );
    this.reset();
    for (const placement of placements) this.#nodes.set(placement.node, placement.nativeNode);
    this.#setPlacements(PlacementList.of(placements));
    this.#primed = true;
    for (const region of hitRegions) this.#hitRegions.set(hitRegionKey(region), region);
    this.#hitRegionList = hitRegions;
    // A repeated key cannot be addressed by a delta; native never sends one for it.
    if (this.#hitRegions.size !== hitRegions.length) this.#primed = false;
    return placements === full.placements && hitRegions === full.hitRegions
      ? full
      : Object.freeze({ ...full, placements, hitRegions });
  }

  /** The placement of a native node. */
  #find(nativeNode: string): NativeGeometryPlacement | undefined {
    const position = this.#positions.get(nativeNode);
    return position === undefined ? undefined : this.#placements.at(position);
  }

  /** Takes `placements` as the list, and indexes it. */
  #setPlacements(placements: PlacementList): void {
    this.#placements = placements;
    this.#positions = new Map();
    this.#anchored.clear();
    placements.toArray().forEach((placement, position) => {
      this.#positions.set(placement.nativeNode, position);
      this.#noteAnchor(position, placement);
    });
  }

  #noteAnchor(position: number, { visibleChildAnchor }: NativeGeometryPlacement): void {
    if (visibleChildAnchor === undefined || visibleChildAnchor === null) {
      this.#anchored.delete(position);
    } else this.#anchored.add(position);
  }

  /**
   * Applies the placements of a delta. Moved whole, a placement keeps everything but its
   * rectangles, so a run is kept as such. One that replaces another takes its place; a new one
   * goes to the end.
   */
  #patchPlacements(
    { placements: changed, removedPlacements: removed, shifts: runs }: PackedPlacements,
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): void {
    if (changed.length === 0 && removed.length === 0 && runs.length === 0) return;
    const previous = this.#placements;
    // A run past the end names a placement the baseline lacks.
    if (runs.some(({ start, count }) => start + count > previous.length)) {
      throw fail("the artifact shifted placements past the end of the baseline", artifactPath);
    }
    this.#renameNodes(changed, removed, artifactPath, fail);
    const replaced = new Map<number, NativeGeometryPlacement>();
    for (const placement of changed) {
      const position = this.#positions.get(placement.nativeNode);
      if (position !== undefined) replaced.set(position, placement);
    }
    if (removed.length > 0 || replaced.size < changed.length) {
      const gone = new Set(removed);
      const moved = runs.length === 0 ? previous : previous.revised(runs, new Map());
      const kept = moved
        .toArray()
        .flatMap((placement, position) =>
          gone.has(placement.nativeNode) ? [] : (replaced.get(position) ?? placement),
        );
      const added = changed.filter(
        ({ nativeNode }) => gone.has(nativeNode) || !this.#positions.has(nativeNode),
      );
      if (kept.length + added.length > MAX_NATIVE_GEOMETRY_PLACEMENTS) {
        throw fail("the artifact returned too many native geometry placements", artifactPath);
      }
      this.#setPlacements(PlacementList.of(Object.freeze([...kept, ...added])));
      this.#validateAnchors(artifactPath, fail);
      return;
    }
    this.#placements = previous.revised(runs, replaced);
    for (const [position, placement] of replaced) this.#noteAnchor(position, placement);
    // An anchor reads its owner and its child, which a run may move apart: every anchor is
    // checked after a move, and only those on a replaced placement otherwise.
    this.#validateAnchors(
      artifactPath,
      fail,
      runs.length > 0 ? undefined : new Set(changed.map((placement) => placement.nativeNode)),
    );
  }

  #validateAnchors(
    artifactPath: string,
    fail: NativeGeometryFailure,
    changed?: ReadonlySet<string>,
  ): void {
    const owners = [...this.#anchored].flatMap((position) => this.#placements.at(position) ?? []);
    validateNativeGeometryVisibleChildAnchors(owners, artifactPath, fail, changed, (nativeNode) =>
      this.#find(nativeNode),
    );
  }

  #refreshHitRegions(
    changed: readonly NativeGeometryHitRegion[],
    removed: readonly string[],
  ): void {
    const previous = this.#hitRegionList;
    const positions = removed.length > 0 ? undefined : this.#regionPositions();
    const replaced = positions === undefined ? undefined : replacedPositions(changed, positions);
    if (replaced === undefined) {
      this.#hitRegionList = Object.freeze([...this.#hitRegions.values()]);
      this.#hitRegionPositions = undefined;
      return;
    }
    const next = [...previous];
    replaced.forEach((position, at) => {
      const region = changed[at];
      if (region !== undefined) next[position] = region;
    });
    this.#hitRegionList = Object.freeze(next);
    recordArrayPatch(this.#hitRegionList, previous, replaced);
  }

  /** The position of each hit region by its key, indexed once per list rebuild. */
  #regionPositions(): Map<string, number> {
    this.#hitRegionPositions ??= new Map(
      this.#hitRegionList.map((region, position) => [hitRegionKey(region), position]),
    );
    return this.#hitRegionPositions;
  }

  /** Keeps `#nodes` in step with a delta, and refuses a node or native node that it repeats. */
  #renameNodes(
    changed: readonly NativeGeometryPlacement[],
    removed: readonly string[],
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): void {
    const gone = new Set<string>();
    for (const nativeNode of removed) {
      const old = gone.has(nativeNode) ? undefined : this.#find(nativeNode);
      if (old === undefined) {
        throw fail(`the artifact removed unknown native geometry node ${nativeNode}`, artifactPath);
      }
      gone.add(nativeNode);
      this.#nodes.delete(old.node);
    }
    for (const { nativeNode } of changed) {
      const old = gone.has(nativeNode) ? undefined : this.#find(nativeNode);
      if (old !== undefined) this.#nodes.delete(old.node);
    }
    const seen = new Set<string>();
    for (const { node, nativeNode } of changed) {
      if (seen.has(nativeNode)) {
        throw fail(
          `the artifact returned duplicate native geometry native node ${nativeNode}`,
          artifactPath,
        );
      }
      seen.add(nativeNode);
      if (this.#nodes.has(node)) {
        throw fail(`the artifact returned duplicate native geometry node ${node}`, artifactPath);
      }
      this.#nodes.set(node, nativeNode);
    }
  }

  #mergeHitRegions(
    changed: readonly NativeGeometryHitRegion[],
    removed: readonly string[],
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): boolean {
    const regions = this.#hitRegions;
    if (changed.length === 0 && removed.length === 0) return false;
    for (const key of removed) {
      if (!regions.delete(key)) {
        throw fail(`the artifact removed unknown native hit region ${key}`, artifactPath);
      }
    }
    const seen = new Set<string>();
    for (const region of changed) {
      const key = hitRegionKey(region);
      if (seen.has(key)) {
        throw fail(`the artifact returned duplicate native hit region ${key}`, artifactPath);
      }
      seen.add(key);
      regions.set(key, region);
    }
    if (regions.size > MAX_NATIVE_GEOMETRY_HIT_REGIONS) {
      throw fail("the artifact returned too many native geometry hit regions", artifactPath);
    }
    return true;
  }
}
