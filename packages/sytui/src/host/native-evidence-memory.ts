import type { NativeInteractionGeometry, NativeTargetBinding } from "./index.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import { isProduced } from "./native-evidence-edits.ts";
import type {
  InteractionHitRecord,
  NativeInteractionFocusCandidate,
  NativeInteractionTarget,
  ValidatedEvidence,
} from "./native-interaction-evidence.ts";
import type { NativeProjection } from "./native-interaction-projection.ts";
import type { NormalizedOverlays } from "./native-overlay-geometry.ts";
import type { PlacementItems } from "./placement-items.ts";
import type { HitRegionRecord } from "./placement-list.ts";
import { RecentMemo } from "./recent-memo.ts";

/** The geometry of a commit under the public nodes of `bindings`. */
export interface BoundGeometry {
  readonly bindings: readonly NativeTargetBinding[];
  readonly placements: PlacementItems;
  readonly hitRegions: readonly HitRegionRecord[] | undefined;
  readonly bound: NativeInteractionGeometry;
}

/** The evidence of a commit, and all it was derived from. */
export interface EvidenceCore {
  readonly targets: InputInteractionArtifactSnapshot["targets"];
  readonly hitRegionSource: InputInteractionArtifactSnapshot["hitRegions"];
  readonly focusScopes: InputInteractionArtifactSnapshot["focusScopes"];
  readonly placements: PlacementItems | undefined;
  readonly geometryHitRegions: readonly HitRegionRecord[] | undefined;
  readonly bindings: readonly NativeTargetBinding[];
  readonly session: bigint;
  readonly boundPlacements: PlacementItems | undefined;
  readonly boundHitRegions: readonly HitRegionRecord[] | undefined;
  readonly nativeTargets: readonly NativeInteractionTarget[];
  /** The positions of `targets` without a placement, which have no native target. */
  readonly unplaced: readonly number[];
  readonly nativeHitRegions: readonly InteractionHitRecord[];
  readonly focusCandidates: readonly NativeInteractionFocusCandidate[];
}

/**
 * What the last commits of one session gave, for the next one to start from. Its interaction host
 * owns it: sessions of one process do not take it from each other, and it ends with the session.
 */
export class NativeEvidenceMemory {
  overlays: NormalizedOverlays | undefined;
  /** The next commit that replaced only a few entries of this binds only those. */
  bound: BoundGeometry | undefined;
  /** The assembler shares unchanged arrays, so a commit that moves nothing takes these as they are. */
  core: EvidenceCore | undefined;
  /** The last target of each node, so that one which moved, or whose neighbours changed, keeps its own. */
  readonly targets = new Map<bigint, NativeInteractionTarget>();
  /**
   * A text-only commit republishes the same target, hit-region and focus arrays against the same
   * semantic arrays, which already passed; only the commit scalars are checked again.
   */
  readonly validations = new RecentMemo<ValidatedEvidence>(4, isProduced);
  readonly projections = new RecentMemo<NativeProjection>(4, isProduced);
}
