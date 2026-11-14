import type { InteractionRect } from "../core/index.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import type {
  NativeInteractionHitRegion,
  NativeInteractionTarget,
} from "./native-interaction-evidence.ts";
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
  const derived =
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
  const projected = Object.freeze({
    ...derived,
    rect: nativeRect(region.rect, "evidence.hit-region.rect"),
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
