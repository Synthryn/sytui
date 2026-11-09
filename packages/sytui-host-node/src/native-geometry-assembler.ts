import {
  MAX_NATIVE_GEOMETRY_HIT_REGIONS,
  MAX_NATIVE_GEOMETRY_PLACEMENTS,
  isRecord,
  nativeGeometryArray,
  nativeGeometryEnvelope,
  nativeGeometryHitRegions,
  nativeGeometryPlacements,
  parseNativeGeometry,
  type NativeGeometryFailure,
  type NativeGeometryHitRegion,
  type NativeGeometryPlacement,
  type NativeInteractionGeometry,
} from "./native-geometry.ts";
import { validateNativeGeometryVisibleChildAnchors } from "./native-geometry-visible-anchor.ts";

function hitRegionKey(region: NativeGeometryHitRegion): string {
  return `${region.target.nativeNode}/${region.owner.nativeNode}`;
}

function removedKeys(
  value: unknown,
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
): readonly string[] {
  const keys = nativeGeometryArray(
    value,
    label,
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    artifactPath,
    fail,
    `the artifact returned invalid ${label}`,
    `the artifact returned too many ${label}`,
  );
  const strings = keys.filter((key): key is string => typeof key === "string");
  if (strings.length !== keys.length) {
    throw fail(`the artifact returned invalid ${label}`, artifactPath);
  }
  return strings;
}

/**
 * Rebuilds the full applied geometry from the native event drain, which sends
 * only entries that changed since the previous drained witness (`delta`) or a
 * complete snapshot. Every drained witness must pass through `apply` in order;
 * after a throw the native side must also drop its baseline.
 */
export class NativeGeometryAssembler {
  readonly #placements = new Map<string, NativeGeometryPlacement>();
  readonly #nodes = new Map<string, string>();
  #hitRegions: Map<string, NativeGeometryHitRegion> | undefined;
  #primed = false;
  #placementList: readonly NativeGeometryPlacement[] = Object.freeze([]);
  #hitRegionList: readonly NativeGeometryHitRegion[] | undefined;

  reset(): void {
    this.#placements.clear();
    this.#nodes.clear();
    this.#hitRegions = undefined;
    this.#hitRegionList = undefined;
    this.#placementList = Object.freeze([]);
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
    if (!isRecord(value) || value.delta !== true) {
      const full = parseNativeGeometry(value, artifactPath, fail);
      if (full !== null) this.#load(full);
      return full;
    }
    if (!this.#primed) {
      throw fail("the artifact returned a geometry delta without a baseline", artifactPath);
    }
    const envelope = nativeGeometryEnvelope(value, artifactPath, fail);
    const changedPlacements = nativeGeometryPlacements(value.placements, artifactPath, fail);
    const removedPlacements = removedKeys(
      value.removed_placements ?? value.removedPlacements,
      "native removed placements",
      artifactPath,
      fail,
    );
    const hitRegionsValue = value.hit_regions ?? value.hitRegions;
    const changedHitRegions =
      hitRegionsValue === undefined
        ? []
        : nativeGeometryHitRegions(hitRegionsValue, artifactPath, fail);
    const removedHitRegions = removedKeys(
      value.removed_hit_regions ?? value.removedHitRegions,
      "native removed hit regions",
      artifactPath,
      fail,
    );
    if (
      this.#hitRegions === undefined &&
      (changedHitRegions.length > 0 || removedHitRegions.length > 0)
    ) {
      throw fail("the artifact returned a hit region delta without a baseline", artifactPath);
    }
    const placementsChanged = this.#mergePlacements(
      changedPlacements,
      removedPlacements,
      artifactPath,
      fail,
    );
    const hitRegionsChanged = this.#mergeHitRegions(
      changedHitRegions,
      removedHitRegions,
      artifactPath,
      fail,
    );
    if (placementsChanged) {
      this.#placementList = Object.freeze([...this.#placements.values()]);
      validateNativeGeometryVisibleChildAnchors(this.#placementList, artifactPath, fail);
    }
    if (hitRegionsChanged && this.#hitRegions !== undefined) {
      this.#hitRegionList = Object.freeze([...this.#hitRegions.values()]);
    }
    return Object.freeze({
      ...envelope,
      placements: this.#placementList,
      ...(this.#hitRegionList === undefined ? {} : { hitRegions: this.#hitRegionList }),
    });
  }

  #load(full: NativeInteractionGeometry): void {
    this.reset();
    for (const placement of full.placements) {
      this.#placements.set(placement.nativeNode, placement);
      this.#nodes.set(placement.node, placement.nativeNode);
    }
    this.#placementList = full.placements;
    this.#primed = true;
    if (full.hitRegions === undefined) return;
    const regions = new Map<string, NativeGeometryHitRegion>();
    for (const region of full.hitRegions) regions.set(hitRegionKey(region), region);
    this.#hitRegions = regions;
    this.#hitRegionList = full.hitRegions;
    // A repeated key cannot be addressed by a delta; native never sends one for it.
    if (regions.size !== full.hitRegions.length) this.#primed = false;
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
