import {
  MAX_NATIVE_GEOMETRY_HIT_REGIONS,
  MAX_NATIVE_GEOMETRY_PLACEMENTS,
  nativeGeometryEnvelope,
  nativeGeometrySnapshot,
  parseNativeGeometry,
  type NativeGeometryFailure,
  type NativeGeometryHitRegion,
  type NativeGeometryPlacement,
  type NativeInteractionGeometry,
} from "./native-geometry.ts";
import { unpackNativeGeometry, type NativeGeometryShift } from "./native-geometry-packed.ts";
import { shiftPlacement } from "./geometry-translation.ts";
import { recordArrayPatch } from "../runtime/array-patch.ts";
import { validateNativeGeometryVisibleChildAnchors } from "./native-geometry-visible-anchor.ts";
import { isRecord } from "../runtime/guards.ts";

function hitRegionKey(region: NativeGeometryHitRegion): string {
  return `${region.target.nativeNode}/${region.owner.nativeNode}`;
}

function keyOfEntry(entry: NativeGeometryPlacement | NativeGeometryHitRegion): string {
  return "nativeNode" in entry ? entry.nativeNode : hitRegionKey(entry);
}

/**
 * The list position each of `changed` replaces, or `undefined` when one is new to the list (so
 * the list grows) or two share a position.
 */
function replacedPositions(
  changed: readonly (NativeGeometryPlacement | NativeGeometryHitRegion)[],
  positions: ReadonlyMap<string, number>,
): number[] | undefined {
  const replaced: number[] = [];
  const seen = new Set<number>();
  for (const entry of changed) {
    const position = positions.get(keyOfEntry(entry));
    if (position === undefined || seen.has(position)) return undefined;
    seen.add(position);
    replaced.push(position);
  }
  return replaced;
}

/** Whether two decoded geometry values hold the same data. */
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
 * Rebuilds the full applied geometry from the native event drain, which sends
 * its entries packed: either only those that changed since the previous
 * drained witness (`delta`) or a complete snapshot. Every drained witness must
 * pass through `apply` in order; after a throw the native side must also drop
 * its baseline.
 */
export class NativeGeometryAssembler {
  readonly #placements = new Map<string, NativeGeometryPlacement>();
  readonly #nodes = new Map<string, string>();
  #hitRegions: Map<string, NativeGeometryHitRegion> | undefined;
  #primed = false;
  #placementList: readonly NativeGeometryPlacement[] = Object.freeze([]);
  #hitRegionList: readonly NativeGeometryHitRegion[] | undefined;
  /** Where each native node (hit region key) sits in its list; built when a patch first needs it. */
  #placementPositions: Map<string, number> | undefined;
  #hitRegionPositions: Map<string, number> | undefined;

  reset(): void {
    this.#placements.clear();
    this.#nodes.clear();
    this.#hitRegions = undefined;
    this.#hitRegionList = undefined;
    this.#placementList = Object.freeze([]);
    this.#placementPositions = undefined;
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
      // Object-form deltas predate native slice 0.20; read as a snapshot one would drop entries.
      if (isRecord(value) && value.delta === true) {
        throw fail("the artifact returned a geometry delta without packed entries", artifactPath);
      }
      // A snapshot with one object per entry, as every read but the event drain returns it.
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
    if (
      this.#hitRegions === undefined &&
      (packed.hitRegions.length > 0 || packed.removedHitRegions.length > 0)
    ) {
      throw fail("the artifact returned a hit region delta without a baseline", artifactPath);
    }
    if (packed.shifts.length > 0 && packed.removedPlacements.length > 0) {
      throw fail("the artifact shifted placements of a list it also removed from", artifactPath);
    }
    // Moved whole, a placement keeps everything but its rectangles: it is derived from the record
    // it moves instead of decoded, and its place in the list is its place in the map.
    const moved = this.#movePlacements(packed.shifts, [artifactPath, fail]);
    const placements = packed.placements;
    const hitRegions = packed.hitRegions;
    const placementsChanged = this.#mergePlacements(
      placements,
      packed.removedPlacements,
      artifactPath,
      fail,
    );
    const hitRegionsChanged = this.#mergeHitRegions(
      hitRegions,
      packed.removedHitRegions,
      artifactPath,
      fail,
    );
    if (placementsChanged || moved.length > 0) {
      this.#refreshPlacements(
        placements,
        packed.removedPlacements,
        [packed.shifts, moved],
        artifactPath,
        fail,
      );
    }
    if (hitRegionsChanged && this.#hitRegions !== undefined) {
      this.#refreshHitRegions(hitRegions, packed.removedHitRegions);
    }
    return Object.freeze({
      ...envelope,
      placements: this.#placementList,
      ...(this.#hitRegionList === undefined ? {} : { hitRegions: this.#hitRegionList }),
    });
  }

  /** Takes `full` as the baseline; the result is `full` holding the retained records it repeats. */
  #load(full: NativeInteractionGeometry): NativeInteractionGeometry {
    const placements = retainEqual(full.placements, this.#placementList, (placement) =>
      this.#placements.get(placement.nativeNode),
    );
    const known = this.#hitRegions;
    const hitRegions =
      full.hitRegions === undefined
        ? undefined
        : retainEqual(full.hitRegions, this.#hitRegionList, (region) =>
            known?.get(hitRegionKey(region)),
          );
    this.reset();
    for (const placement of placements) {
      this.#placements.set(placement.nativeNode, placement);
      this.#nodes.set(placement.node, placement.nativeNode);
    }
    this.#placementList = placements;
    this.#primed = true;
    if (hitRegions !== undefined) {
      const regions = new Map<string, NativeGeometryHitRegion>();
      for (const region of hitRegions) regions.set(hitRegionKey(region), region);
      this.#hitRegions = regions;
      this.#hitRegionList = hitRegions;
      // A repeated key cannot be addressed by a delta; native never sends one for it.
      if (regions.size !== hitRegions.length) this.#primed = false;
    }
    return placements === full.placements && hitRegions === full.hitRegions
      ? full
      : Object.freeze({ ...full, placements, ...(hitRegions === undefined ? {} : { hitRegions }) });
  }

  /**
   * Moves the placements of the baseline list that `runs` name, in the map, and returns them in
   * run order. A run past the end names a placement the baseline lacks.
   */
  #movePlacements(
    runs: readonly NativeGeometryShift[],
    [artifactPath, fail]: readonly [string, NativeGeometryFailure],
  ): NativeGeometryPlacement[] {
    const moved: NativeGeometryPlacement[] = [];
    const list = this.#placementList;
    for (const run of runs) {
      if (run.start + run.count > list.length) {
        throw fail("the artifact shifted placements past the end of the baseline", artifactPath);
      }
      for (let position = run.start; position < run.start + run.count; position += 1) {
        const entry = list[position];
        if (entry === undefined) continue;
        const placement = shiftPlacement(entry, run.columns, run.rows);
        // The key is the entry's own: setting it again keeps its place in the map.
        this.#placements.set(entry.nativeNode, placement);
        moved.push(placement);
      }
    }
    return moved;
  }

  /**
   * Rebuilds the placement list after a merge. A merge that only replaced and moved entries keeps
   * their order (a `Map` entry set again keeps its place), so the list is the last one with those
   * positions replaced, and the replaced and moved positions are recorded for consumers.
   */
  #refreshPlacements(
    changed: readonly NativeGeometryPlacement[],
    removed: readonly string[],
    [runs, moved]: readonly [readonly NativeGeometryShift[], readonly NativeGeometryPlacement[]],
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): void {
    const previous = this.#placementList;
    const positions =
      removed.length === 0 && changed.length > 0
        ? this.#positions(previous, "placement")
        : undefined;
    const replaced =
      removed.length > 0
        ? undefined
        : changed.length === 0
          ? []
          : positions === undefined
            ? undefined
            : replacedPositions(changed, positions);
    if (replaced === undefined) {
      this.#placementList = Object.freeze([...this.#placements.values()]);
      this.#placementPositions = undefined;
      validateNativeGeometryVisibleChildAnchors(this.#placementList, artifactPath, fail);
      return;
    }
    const next = [...previous];
    let at = 0;
    for (const run of runs) {
      for (let position = run.start; position < run.start + run.count; position += 1) {
        const placement = moved[at];
        at += 1;
        if (placement !== undefined) next[position] = placement;
      }
    }
    replaced.forEach((position, index) => {
      const placement = changed[index];
      if (placement !== undefined) next[position] = placement;
    });
    this.#placementList = Object.freeze(next);
    recordArrayPatch(this.#placementList, previous, replaced, runs);
    // An anchor reads its owner and its child, which a run may move apart: every anchor is
    // checked after a move, and only those on a replaced placement otherwise.
    validateNativeGeometryVisibleChildAnchors(
      this.#placementList,
      artifactPath,
      fail,
      runs.length > 0 ? undefined : new Set(changed.map((placement) => placement.nativeNode)),
      (nativeNode) => this.#placements.get(nativeNode),
    );
  }

  #refreshHitRegions(
    changed: readonly NativeGeometryHitRegion[],
    removed: readonly string[],
  ): void {
    const previous = this.#hitRegionList;
    const positions =
      previous === undefined || removed.length > 0
        ? undefined
        : this.#positions(previous, "hitRegion");
    const replaced = positions === undefined ? undefined : replacedPositions(changed, positions);
    if (previous === undefined || replaced === undefined) {
      this.#hitRegionList = Object.freeze([...(this.#hitRegions?.values() ?? [])]);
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

  /** The position of each entry of `list` by its key, indexed once per list rebuild. */
  #positions(
    list: readonly (NativeGeometryPlacement | NativeGeometryHitRegion)[],
    kind: "placement" | "hitRegion",
  ): Map<string, number> {
    const known = kind === "placement" ? this.#placementPositions : this.#hitRegionPositions;
    if (known !== undefined) return known;
    const built = new Map<string, number>();
    list.forEach((entry, position) => {
      built.set(keyOfEntry(entry), position);
    });
    if (kind === "placement") this.#placementPositions = built;
    else this.#hitRegionPositions = built;
    return built;
  }

  #mergePlacements(
    changed: readonly NativeGeometryPlacement[],
    removed: readonly string[],
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): boolean {
    if (changed.length === 0 && removed.length === 0) return false;
    for (const nativeNode of removed) {
      const old = this.#placements.get(nativeNode);
      if (old === undefined) {
        throw fail(`the artifact removed unknown native geometry node ${nativeNode}`, artifactPath);
      }
      this.#placements.delete(nativeNode);
      this.#nodes.delete(old.node);
    }
    for (const placement of changed) {
      const old = this.#placements.get(placement.nativeNode);
      if (old !== undefined) this.#nodes.delete(old.node);
    }
    const seen = new Set<string>();
    for (const placement of changed) {
      if (seen.has(placement.nativeNode)) {
        throw fail(
          `the artifact returned duplicate native geometry native node ${placement.nativeNode}`,
          artifactPath,
        );
      }
      seen.add(placement.nativeNode);
      if (this.#nodes.has(placement.node)) {
        throw fail(
          `the artifact returned duplicate native geometry node ${placement.node}`,
          artifactPath,
        );
      }
      this.#nodes.set(placement.node, placement.nativeNode);
      this.#placements.set(placement.nativeNode, placement);
    }
    if (this.#placements.size > MAX_NATIVE_GEOMETRY_PLACEMENTS) {
      throw fail("the artifact returned too many native geometry placements", artifactPath);
    }
    return true;
  }

  #mergeHitRegions(
    changed: readonly NativeGeometryHitRegion[],
    removed: readonly string[],
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): boolean {
    const regions = this.#hitRegions;
    if (regions === undefined || (changed.length === 0 && removed.length === 0)) return false;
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
