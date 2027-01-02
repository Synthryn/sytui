import type { HitRegion } from "../../src/core/interaction-pointer.ts";
import { absoluteArtifacts } from "../../src/host/absolute-artifacts.ts";
import type { InputInteractionArtifactSnapshot } from "../../src/host/index.ts";

/** The hit regions of a snapshot, as applications read them: with where they are. */
export const hitRegionsOf = (
  artifacts: InputInteractionArtifactSnapshot | null,
): readonly HitRegion[] => (artifacts === null ? [] : absoluteArtifacts(artifacts).hitRegions);
