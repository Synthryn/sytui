import type { NativeGeometryFailure } from "./native-geometry.ts";
import type {
  NativeGeometryPlacement,
  NativeGeometryTarget,
  NativeGeometryVisibleChildAnchor,
} from "./native-geometry-model.ts";
import { isRecord, isUint32 } from "../runtime/guards.ts";

type NativeGeometryTargetParser = (
  value: unknown,
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
) => NativeGeometryTarget;

export function parseNativeGeometryVisibleChildAnchor(
  placement: Readonly<Record<string, unknown>>,
  artifactPath: string,
  index: number,
  fail: NativeGeometryFailure,
  parseTarget: NativeGeometryTargetParser,
): NativeGeometryVisibleChildAnchor | null | undefined {
  const value = placement.visibleChildAnchor;
  if (value === undefined || value === null) return value;
  if (!isRecord(value)) {
    throw fail(
      `native geometry placement ${index} visible child anchor is not an object`,
      artifactPath,
    );
  }
  const intraChildRow = value.intraChildRow;
  const viewportRow = value.viewportRow;
  if (!isUint32(intraChildRow) || !isUint32(viewportRow)) {
    throw fail(
      `native geometry placement ${index} visible child anchor has invalid row offsets`,
      artifactPath,
    );
  }
  return Object.freeze({
    child: parseTarget(
      value.child,
      `geometry placement ${index} visible child anchor target`,
      artifactPath,
      fail,
    ),
    intraChildRow,
    viewportRow,
  });
}

/**
 * Checks every visible-child anchor against the placement it names. With `changed` (the native
 * nodes of the placements that differ from the last checked list) only the anchors that name a
 * changed placement or sit on one are checked: the rest compare unchanged placements, and passed.
 * `lookup` finds a placement by native node; without it the list is indexed on first use.
 */
export function validateNativeGeometryVisibleChildAnchors(
  placements: readonly NativeGeometryPlacement[],
  artifactPath: string,
  fail: NativeGeometryFailure,
  changed?: ReadonlySet<string>,
  lookup?: (nativeNode: string) => NativeGeometryPlacement | undefined,
): void {
  let indexed: Map<string, NativeGeometryPlacement> | undefined;
  const find =
    lookup ??
    ((nativeNode: string): NativeGeometryPlacement | undefined => {
      if (indexed === undefined) {
        indexed = new Map();
        for (const placement of placements) indexed.set(placement.nativeNode, placement);
      }
      return indexed.get(nativeNode);
    });
  for (let index = 0; index < placements.length; index += 1) {
    const owner = placements[index];
    const anchor = owner?.visibleChildAnchor;
    if (owner === undefined || anchor === undefined || anchor === null) continue;
    // A scroll box squeezed to no width or height shows nothing, so it has no row to keep.
    if (!owner.visible) continue;
    if (
      changed !== undefined &&
      !changed.has(owner.nativeNode) &&
      !changed.has(anchor.child.nativeNode)
    ) {
      continue;
    }
    const named = find(anchor.child.nativeNode);
    const child =
      named !== undefined &&
      named.node === anchor.child.node &&
      named.generation === anchor.child.generation
        ? named
        : undefined;
    if (
      owner.isOverlay !== child?.isOverlay ||
      child === undefined ||
      child.owner !== owner.node ||
      child.nativeOwner !== owner.nativeNode ||
      !child.visible ||
      anchor.intraChildRow >= child.rect.height ||
      anchor.viewportRow >= owner.contentRect.height ||
      child.rect.row + anchor.intraChildRow !== owner.contentRect.row + anchor.viewportRow
    ) {
      throw fail(
        `the artifact returned a stale native visible child anchor for placement ${owner.node}`,
        artifactPath,
      );
    }
  }
}
