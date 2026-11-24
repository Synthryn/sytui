import { patchedPositions } from "../runtime/array-patch.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import type { NativeInteractionEvidence } from "./native-interaction-evidence.ts";

type EvidenceRegions = NonNullable<NativeInteractionEvidence["hitRegions"]>;
type ArtifactRegions = InputInteractionArtifactSnapshot["hitRegions"];

// Where each target/owner pair sits among the native regions of an array.
const REGION_PAIRS = new WeakMap<EvidenceRegions, ReadonlyMap<string, readonly number[]>>();

function regionPairPositions(regions: EvidenceRegions): ReadonlyMap<string, readonly number[]> {
  const known = REGION_PAIRS.get(regions);
  if (known !== undefined) return known;
  const built = new Map<string, number[]>();
  regions.forEach((region, position) => {
    const key = `${region.target.node}/${region.owner.node}`;
    const positions = built.get(key);
    if (positions === undefined) built.set(key, [position]);
    else positions.push(position);
  });
  REGION_PAIRS.set(regions, built);
  return built;
}

/** A patched array replaces regions by ones of the same pair, so it keeps its base's pair index. */
export function carryRegionPairs(regions: EvidenceRegions, base: EvidenceRegions): void {
  const known = REGION_PAIRS.get(base);
  if (known !== undefined && !REGION_PAIRS.has(regions)) REGION_PAIRS.set(regions, known);
}

/**
 * The positions of the native `regions` that read a semantic hit region `after` replaced in
 * `before`: those of the same target/owner pair, before or after the replacement. `undefined`
 * when the semantic arrays differ in more than a few records, so any region may read a changed one.
 */
export function regionsReadingArtifacts(
  regions: EvidenceRegions,
  before: ArtifactRegions,
  after: ArtifactRegions,
): readonly number[] | undefined {
  const positions = patchedPositions(after, before);
  if (positions === undefined) return undefined;
  if (positions.length === 0) return [];
  const pairs = regionPairPositions(regions);
  const found = new Set<number>();
  for (const position of positions) {
    for (const region of [before[position], after[position]]) {
      if (region === undefined) continue;
      for (const at of pairs.get(`${region.targetId}/${region.ownerId}`) ?? []) found.add(at);
    }
  }
  return [...found];
}
