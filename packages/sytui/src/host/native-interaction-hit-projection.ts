import type { InteractionRect } from "../core/interaction-pointer.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import type {
  NativeInteractionHitRegion,
  NativeInteractionTarget,
} from "./native-interaction-evidence.ts";
import { DEEP_FROZEN } from "../core/interaction-prepared-private.ts";
import { sameArtifactData } from "./interaction-artifact-sharing.ts";

type ArtifactRegion = InputInteractionArtifactSnapshot["hitRegions"][number];
type ArtifactTarget = InputInteractionArtifactSnapshot["targets"][number];

export function safeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) throw new TypeError(`${label} must be a safe integer`);
  return value;
}

function nonNegativeDimension(value: number, label: string): number {
  const normalized = safeInteger(value, label);
  if (normalized < 0) throw new TypeError(`${label} must be non-negative`);
  return normalized;
}

export function nativeRect(value: InteractionRect, label: string): InteractionRect {
  return Object.freeze({
    column: safeInteger(value.column, `${label}.column`),
    row: safeInteger(value.row, `${label}.row`),
    width: nonNegativeDimension(value.width, `${label}.width`),
    height: nonNegativeDimension(value.height, `${label}.height`),
  });
}

interface ProjectedHitRegion {
  readonly original: ArtifactRegion | undefined;
  readonly layer: ArtifactTarget["layer"];
  readonly visible: boolean;
  readonly pointerEvents: ArtifactTarget["pointerEvents"];
  readonly disabled: boolean;
  readonly result: ArtifactRegion;
}

type OptionalRect = InteractionRect | null | undefined;

function sameRect(next: OptionalRect, published: OptionalRect): boolean {
  if (next === undefined || next === null || published === undefined || published === null) {
    return next === published;
  }
  return (
    next.column === published.column &&
    next.row === published.row &&
    next.width === published.width &&
    next.height === published.height
  );
}

function sameParts(
  next: readonly InteractionRect[] | undefined,
  published: readonly InteractionRect[] | undefined,
): boolean {
  if (next === undefined || published === undefined) return next === published;
  return (
    next.length === published.length &&
    next.every((part, index) => sameRect(part, published[index]))
  );
}

/** Whether projecting `region` onto the published `original` would rebuild exactly `original`. */
function repeatsOriginal(region: NativeInteractionHitRegion, original: ArtifactRegion): boolean {
  return (
    sameRect(region.rect, original.rect) &&
    sameParts(region.parts, original.parts) &&
    (region.clipRect === undefined || sameRect(region.clipRect, original.clipRect)) &&
    (region.ownerSpan === undefined || sameRect(region.ownerSpan, original.ownerSpan)) &&
    (region.scrollOffset === undefined ||
      (original.scrollOffset !== undefined &&
        region.scrollOffset.column === original.scrollOffset.column &&
        region.scrollOffset.row === original.scrollOffset.row)) &&
    (region.paintOrder === undefined || region.paintOrder === original.paintOrder) &&
    (region.visible === undefined || region.visible === original.visible)
  );
}

// A frozen native region projects to the same record while the artifact facts it reads stay put.
const PROJECTED_HIT_REGIONS = new WeakMap<NativeInteractionHitRegion, ProjectedHitRegion>();

export function projectedHitRegion(
  region: NativeInteractionHitRegion,
  targetWitness: NativeInteractionTarget,
  ownerWitness: NativeInteractionTarget,
  original: ArtifactRegion | undefined,
  targetArtifact: ArtifactTarget,
): ArtifactRegion {
  const known = PROJECTED_HIT_REGIONS.get(region);
  if (
    known !== undefined &&
    known.original === original &&
    known.layer === targetArtifact.layer &&
    known.visible === targetArtifact.visible &&
    known.pointerEvents === targetArtifact.pointerEvents &&
    known.disabled === targetArtifact.disabled
  ) {
    return known.result;
  }
  // A steady frame: native geometry repeats what the published record says, so nothing is rebuilt.
  if (original !== undefined && repeatsOriginal(region, original)) return original;
  const derived: ArtifactRegion =
    original ??
    Object.freeze({
      targetId: targetWitness.node,
      ownerId: ownerWitness.node,
      rect: nativeRect(region.rect, "evidence.hit-region.rect"),
      layer: targetArtifact.layer,
      paintOrder: region.paintOrder ?? 0,
      visible: region.visible ?? targetArtifact.visible,
      pointerEvents: targetArtifact.pointerEvents,
      disabled: targetArtifact.disabled,
    });
  // The parts go with the rectangle: without new ones the region covers all of it.
  const { parts: _, ...whole } = derived;
  const projected = Object.freeze({
    ...whole,
    rect: nativeRect(region.rect, "evidence.hit-region.rect"),
    ...(region.parts === undefined
      ? {}
      : {
          parts: Object.freeze(
            region.parts.map((part) => nativeRect(part, "evidence.hit-region.parts")),
          ),
        }),
    ...(region.clipRect === undefined
      ? {}
      : {
          clipRect:
            region.clipRect === null
              ? null
              : nativeRect(region.clipRect, "evidence.hit-region.clipRect"),
        }),
    ...(region.ownerSpan === undefined
      ? {}
      : {
          ownerSpan:
            region.ownerSpan === null
              ? null
              : nativeRect(region.ownerSpan, "evidence.hit-region.ownerSpan"),
        }),
    ...(region.scrollOffset === undefined
      ? {}
      : { scrollOffset: Object.freeze({ ...region.scrollOffset }) }),
    ...(region.paintOrder === undefined ? {} : { paintOrder: region.paintOrder }),
    ...(region.visible === undefined ? {} : { visible: region.visible }),
  });
  // Every field of `projected` is a primitive, rectangles frozen above, or taken from `original`:
  // it is deeply frozen data when `original` is, and publication need not walk it again.
  if (original === undefined || DEEP_FROZEN.has(original)) DEEP_FROZEN.add(projected);
  // An unchanged region keeps the published (already frozen) record.
  const result =
    original !== undefined && sameArtifactData(original, projected) ? original : projected;
  if (Object.isFrozen(region) && (original === undefined || Object.isFrozen(original))) {
    PROJECTED_HIT_REGIONS.set(region, {
      original,
      layer: targetArtifact.layer,
      visible: targetArtifact.visible,
      pointerEvents: targetArtifact.pointerEvents,
      disabled: targetArtifact.disabled,
      result,
    });
  }
  return result;
}
