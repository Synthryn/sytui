import type {
  NativeGeometryFailure,
  NativeGeometryPlacement,
  NativeGeometryTarget,
  NativeGeometryVisibleChildAnchor,
} from "./native-geometry.ts";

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
  const value =
    placement.visible_child_anchor === undefined
      ? placement.visibleChildAnchor
      : placement.visible_child_anchor;
  if (value === undefined || value === null) return value;
  if (!isRecord(value)) {
    throw fail(
      `native geometry placement ${index} visible child anchor is not an object`,
      artifactPath,
    );
  }
  const intraChildRow = value.intra_child_row ?? value.intraChildRow;
  const viewportRow = value.viewport_row ?? value.viewportRow;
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

export function validateNativeGeometryVisibleChildAnchors(
  placements: readonly NativeGeometryPlacement[],
  artifactPath: string,
  fail: NativeGeometryFailure,
): void {
  for (const owner of placements) {
    const anchor = owner.visibleChildAnchor;
    if (anchor === undefined || anchor === null) continue;
    const child = placements.find(
      (candidate) =>
        candidate.node === anchor.child.node &&
        candidate.generation === anchor.child.generation &&
        candidate.nativeNode === anchor.child.nativeNode,
    );
    if (
      owner.isOverlay ||
      !owner.visible ||
      child === undefined ||
      child.owner !== owner.node ||
      child.nativeOwner !== owner.nativeNode ||
      !child.visible ||
      anchor.intraChildRow >= child.rect.height ||
      anchor.viewportRow >= owner.contentRect.height
    ) {
      throw fail(
        `the artifact returned a stale native visible child anchor for placement ${owner.node}`,
        artifactPath,
      );
    }
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isUint32(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff
  );
}
