import type {
  InteractionHitRecord,
  NativeInteractionHitRegion,
} from "./native-interaction-evidence.ts";
import { nativeRect, safeInteger } from "./native-interaction-hit-projection.ts";

const SHAPE_VALIDATED_HIT_REGIONS = new WeakSet<InteractionHitRecord>();

/** The context-free checks of one hit region; a frozen region passes once. */
export function validateHitRegionShape(region: InteractionHitRecord): void {
  if (SHAPE_VALIDATED_HIT_REGIONS.has(region)) return;
  // One without rectangles of its own takes them from placements the decoder checked.
  if (!("place" in region)) validateHitBox(region);
  if (
    region.paintOrder !== undefined &&
    (!Number.isSafeInteger(region.paintOrder) || region.paintOrder < 0)
  )
    throw new TypeError("evidence.hit-region.paintOrder must be non-negative");
  if (region.pointerEvents !== undefined && !["auto", "none"].includes(region.pointerEvents))
    throw new TypeError("evidence.hit-region.pointerEvents is invalid");
  if (region.disabled !== undefined && typeof region.disabled !== "boolean")
    throw new TypeError("evidence.hit-region.disabled must be boolean");
  validateNativeRoundedMask(region);
  if (Object.isFrozen(region)) SHAPE_VALIDATED_HIT_REGIONS.add(region);
}

function validateHitBox(region: NativeInteractionHitRegion): void {
  nativeRect(region.rect, "evidence.hit-region.rect");
  if (region.clipRect !== undefined && region.clipRect !== null)
    nativeRect(region.clipRect, "evidence.hit-region.clipRect");
  if (region.ownerSpan !== undefined && region.ownerSpan !== null)
    nativeRect(region.ownerSpan, "evidence.hit-region.ownerSpan");
  for (const part of region.parts ?? []) nativeRect(part, "evidence.hit-region.parts");
  if (region.scrollOffset !== undefined) {
    safeInteger(region.scrollOffset.column, "evidence.hit-region.scrollOffset.column");
    safeInteger(region.scrollOffset.row, "evidence.hit-region.scrollOffset.row");
  }
  if (region.visible !== undefined && typeof region.visible !== "boolean")
    throw new TypeError("evidence.hit-region.visible must be boolean");
}

function validateNativeRoundedMask(region: InteractionHitRecord): void {
  const mask = region.roundedMask;
  if (mask === undefined || mask === null) return;
  nativeRect(mask.bounds, "evidence.hit-region.roundedMask.bounds");
  if (!/^[1-9][0-9]*$/u.test(mask.shapeGeneration))
    throw new TypeError("evidence.hit-region.roundedMask.shapeGeneration is invalid");
  if (mask.data.length !== mask.bounds.width * mask.bounds.height)
    throw new TypeError("evidence.hit-region.roundedMask.data is stale");
  if (mask.data.some((coverage) => coverage !== 0 && coverage !== 255))
    throw new TypeError("evidence.hit-region.roundedMask.data is not binary");
  if (
    !("place" in region) &&
    region.clipRect !== undefined &&
    region.clipRect !== null &&
    (region.clipRect.column !== mask.bounds.column ||
      region.clipRect.row !== mask.bounds.row ||
      region.clipRect.width !== mask.bounds.width ||
      region.clipRect.height !== mask.bounds.height)
  )
    throw new TypeError("evidence.hit-region.roundedMask.bounds are stale");
}
