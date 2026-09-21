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

// Native snapshots, scenes, and geometry are immutable boundary evidence. Keep
// the cache keyed by their identities so a changed snapshot cannot reuse an
// attestation from a previous frame.
const nativeCellFrameCache = new WeakMap<NativeFrameSnapshot, NativeCellFrameCacheEntry[]>();

export function cachedNativeCellFrame(
  scene: SceneSnapshot,
  native: NativeFrameSnapshot,
  sceneRevision: string,
  unicodeProfileHash: string,
  themeProfileHash: string,
  geometry: NativeInteractionGeometry,
  build: () => CellFrame,
): CellFrame {
  const cached = nativeCellFrameCache
    .get(native)
    ?.find(
      (entry) =>
        entry.scene === scene &&
        entry.geometry === geometry &&
        entry.sceneRevision === sceneRevision &&
        entry.unicodeProfileHash === unicodeProfileHash &&
        entry.themeProfileHash === themeProfileHash,
    );
  if (cached !== undefined) return cached.frame;

  const frame = build();
  if (isImmutableFrameEvidence(scene, native, geometry)) {
    const entries = nativeCellFrameCache.get(native) ?? [];
    entries.push(
      Object.freeze({
        frame,
        geometry,
        scene,
        sceneRevision,
        themeProfileHash,
        unicodeProfileHash,
      }),
    );
    nativeCellFrameCache.set(native, entries);
  }
  return frame;
}

function isImmutableFrameEvidence(
  scene: SceneSnapshot,
  native: NativeFrameSnapshot,
  geometry: NativeInteractionGeometry,
): boolean {
  return isDeeplyFrozen(scene) && isDeeplyFrozen(native) && isDeeplyFrozen(geometry);
}

function isDeeplyFrozen(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || typeof value !== "object") return true;
  if (value instanceof Uint8Array) return true;
  if (seen.has(value)) return true;
  try {
    if (!Object.isFrozen(value)) return false;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor)) return false;
      if (!isDeeplyFrozen(descriptor.value, seen)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
