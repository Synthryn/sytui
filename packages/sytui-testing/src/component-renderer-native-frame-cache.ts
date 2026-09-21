import type { NativeFrameSnapshot, NativeInteractionGeometry } from "@sytui/host-node";
import type { CellFrame, SceneSnapshot } from "@sytui/spec";

interface NativeCellFrameCacheEntry {
  readonly scene: SceneSnapshot;
  readonly geometry: NativeInteractionGeometry;
  readonly sceneRevision: string;
  readonly unicodeProfileHash: string;
  readonly themeProfileHash: string;
  readonly frame: CellFrame;
}

// One entry per applied native commit. The weak key keeps this caller-bound
// cache from retaining completed renderer commits.
const nativeCellFrameCache = new WeakMap<object, NativeCellFrameCacheEntry>();

export function cachedNativeCellFrame(
  owner: object,
  scene: SceneSnapshot,
  native: NativeFrameSnapshot,
  sceneRevision: string,
  unicodeProfileHash: string,
  themeProfileHash: string,
  geometry: NativeInteractionGeometry,
  build: () => CellFrame,
): CellFrame {
  const cached = nativeCellFrameCache.get(owner);
  if (
    cached !== undefined &&
    cached.scene === scene &&
    cached.geometry === geometry &&
    cached.sceneRevision === sceneRevision &&
    cached.unicodeProfileHash === unicodeProfileHash &&
    cached.themeProfileHash === themeProfileHash
  ) {
    return cached.frame;
  }

  const frame = build();
  if (cacheableFrameEvidence(owner, scene, native, geometry)) {
    nativeCellFrameCache.set(
      owner,
      Object.freeze({
        frame,
        geometry,
        scene,
        sceneRevision,
        themeProfileHash,
        unicodeProfileHash,
      }),
    );
  }
  return frame;
}

function cacheableFrameEvidence(
  owner: object,
  scene: SceneSnapshot,
  native: NativeFrameSnapshot,
  geometry: NativeInteractionGeometry,
): boolean {
  if (
    !Object.isFrozen(owner) ||
    !Object.isFrozen(scene) ||
    !Object.isFrozen(scene.nodes) ||
    !Object.isFrozen(native) ||
    !Object.isFrozen(native.spans) ||
    !Object.isFrozen(native.cells) ||
    !Object.isFrozen(geometry) ||
    !Object.isFrozen(geometry.placements)
  ) {
    return false;
  }
  const hitRegions = geometry.hitRegions;
  if (
    hitRegions !== undefined &&
    (!Object.isFrozen(hitRegions) ||
      hitRegions.some((region) => (region.roundedMask?.data.byteLength ?? 0) > 0))
  ) {
    return false;
  }
  return native.cursor === null || Object.isFrozen(native.cursor);
}
