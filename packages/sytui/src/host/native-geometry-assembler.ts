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
import { carried, patchedArray, revisionEdit } from "../runtime/list-edit.ts";
import { validateNativeGeometryVisibleChildAnchors } from "./native-geometry-visible-anchor.ts";
import { isRecord } from "../runtime/guards.ts";

type PackedPlacements = Pick<
  ReturnType<typeof unpackNativeGeometry>,
  "placements" | "removedPlacements" | "shifts"
>;

function hitRegionKey(region: NativeGeometryHitRegion): string {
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

/**
 * Rebuilds full geometry from the event drain's packed entries (a delta or a snapshot). Every
 * drained witness must pass through `apply` in order; after a throw native must drop its baseline.
 */
export class NativeGeometryAssembler {
  /** Each placement's native node by its node. */
  readonly #nodes = new Map<string, string>();
  #primed = false;
  #placements = PlacementList.of(Object.freeze([]));
  /** Where each native node sits in `#placements`. */
  readonly #positions = new Map<string, number>();
  /** The positions in `#placements` that name a visible child. */
  #anchored = new Set<number>();
  #hitRegions: readonly NativeGeometryHitRegion[] = Object.freeze([]);
  /** Where each hit region sits in `#hitRegions`, by its key. */
  readonly #regionPositions = new Map<string, number>();

  reset(): void {
    this.#setPlacements(PlacementList.of(Object.freeze([])));
    this.#nodes.clear();
    this.#setHitRegions(Object.freeze([]));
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
    this.#patchPlacements(packed, artifactPath, fail);
    this.#patchHitRegions(packed.hitRegions, packed.removedHitRegions, artifactPath, fail);
    return geometryOf(envelope, this.#placements, this.#hitRegions);
  }

  #load(full: NativeInteractionGeometry): NativeInteractionGeometry {
    const placements = retainEqual(full.placements, this.#placements.toArray(), (placement) =>
      this.#find(placement.nativeNode),
    );
    const hitRegions = retainEqual(full.hitRegions, this.#hitRegions, (region) => {
      const position = this.#regionPositions.get(hitRegionKey(region));
      return position === undefined ? undefined : this.#hitRegions[position];
    });
    this.reset();
    for (const placement of placements) this.#nodes.set(placement.node, placement.nativeNode);
    this.#setPlacements(PlacementList.of(placements));
    this.#setHitRegions(hitRegions);
    // A repeated key cannot be addressed by a delta; native never sends one for it.
    this.#primed = this.#regionPositions.size === hitRegions.length;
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
    this.#positions.clear();
    this.#anchored.clear();
    placements.toArray().forEach((placement, position) => {
      this.#positions.set(placement.nativeNode, position);
      this.#noteAnchor(position, placement);
    });
  }

  #setHitRegions(hitRegions: readonly NativeGeometryHitRegion[]): void {
    this.#hitRegions = hitRegions;
    this.#regionPositions.clear();
    hitRegions.forEach((region, position) => {
      this.#regionPositions.set(hitRegionKey(region), position);
    });
  }

  #noteAnchor(
    position: number,
    { visibleChildAnchor }: Pick<NativeGeometryPlacement, "visibleChildAnchor">,
  ): void {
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
    const gone = removed.flatMap((nativeNode) => this.#positions.get(nativeNode) ?? []);
    for (const nativeNode of removed) this.#positions.delete(nativeNode);
    const replaced = new Map<number, NativeGeometryPlacement>();
    const added: NativeGeometryPlacement[] = [];
    for (const placement of changed) {
      const position = this.#positions.get(placement.nativeNode);
      if (position === undefined) added.push(placement);
      else replaced.set(position, placement);
    }
    if (this.#positions.size + added.length > MAX_NATIVE_GEOMETRY_PLACEMENTS) {
      throw fail("the artifact returned too many native geometry placements", artifactPath);
    }
    gone.sort((a, b) => a - b);
    this.#placements = previous.revised(runs, { replaced, removed: gone, added });
    for (const [position, placement] of replaced) this.#noteAnchor(position, placement);
    this.#renumberPlacements(gone, added.length);
    // An anchor reads its owner and its child, which a run may move apart: every anchor is
    // checked after a move or when one came or went, else only those on a replaced placement.
    this.#validateAnchors(
      artifactPath,
      fail,
      runs.length + gone.length + added.length > 0
        ? undefined
        : new Set(changed.map((placement) => placement.nativeNode)),
    );
  }

  /** Notes where the placements behind the first of `gone`, and the last `added`, now sit. */
  #renumberPlacements(gone: readonly number[], added: number): void {
    const placements = this.#placements;
    if (gone.length > 0) {
      const lost = new Set(gone);
      const anchored = [...this.#anchored]
        .filter((position) => !lost.has(position))
        .toSorted((a, b) => a - b);
      this.#anchored = new Set(carried(anchored, gone, []));
    }
    for (
      let position = gone[0] ?? placements.length - added;
      position < placements.length;
      position += 1
    ) {
      const identity = placements.identityAt(position);
      if (identity === undefined) continue;
      this.#positions.set(identity.nativeNode, position);
      if (position < placements.length - added) continue;
      const placement = placements.at(position);
      if (placement !== undefined) this.#noteAnchor(position, placement);
    }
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

  /** Applies the hit regions of a delta: one that replaces another takes its place, a new one the end. */
  #patchHitRegions(
    changed: readonly NativeGeometryHitRegion[],
    removed: readonly string[],
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): void {
    if (changed.length === 0 && removed.length === 0) return;
    const positions = this.#regionPositions;
    const gone: number[] = [];
    for (const key of removed) {
      const position = positions.get(key);
      if (position === undefined) {
        throw fail(`the artifact removed unknown native hit region ${key}`, artifactPath);
      }
      positions.delete(key);
      gone.push(position);
    }
    gone.sort((a, b) => a - b);
    const seen = new Set<string>();
    const replaced = new Map<number, NativeGeometryHitRegion>();
    const added: NativeGeometryHitRegion[] = [];
    for (const region of changed) {
      const key = hitRegionKey(region);
      if (seen.has(key)) {
        throw fail(`the artifact returned duplicate native hit region ${key}`, artifactPath);
      }
      seen.add(key);
      const position = positions.get(key);
      if (position === undefined) added.push(region);
      else replaced.set(position, region);
    }
    if (positions.size + added.length > MAX_NATIVE_GEOMETRY_HIT_REGIONS) {
      throw fail("the artifact returned too many native geometry hit regions", artifactPath);
    }
    const previous = this.#hitRegions;
    const { edit, entries } = revisionEdit(previous.length, { replaced, removed: gone, added });
    const next = patchedArray(previous, edit, entries);
    this.#hitRegions = next;
    for (
      let position = gone[0] ?? next.length - added.length;
      position < next.length;
      position += 1
    ) {
      const region = next[position];
      if (region !== undefined) positions.set(hitRegionKey(region), position);
    }
  }
}
