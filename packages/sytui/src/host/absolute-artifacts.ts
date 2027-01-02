import type { HitRegion, HitRegionRecord, HitPlaces } from "../core/interaction-pointer.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";

/** A snapshot whose hit regions say where they are, as applications read it. */
export type AbsoluteArtifactSnapshot = Omit<
  InputInteractionArtifactSnapshot,
  "hitRegions" | "places"
> & {
  readonly hitRegions: readonly HitRegion[];
};

const ABSOLUTE = new WeakMap<InputInteractionArtifactSnapshot, AbsoluteArtifactSnapshot>();
const NO_SCROLL = Object.freeze({ column: 0, row: 0 });

function absoluteRegion(region: HitRegionRecord, places: HitPlaces | undefined): HitRegion {
  if (!("place" in region)) return region;
  if (places === undefined) throw new Error("A hit region names a place of no commit");
  const { place, ...facts } = region;
  // Placements already stand where every scroll moved them.
  return Object.freeze({ ...facts, ...places.boxOf(place), scrollOffset: NO_SCROLL });
}

/** Only the regions of a native commit are kept by their placements, and those come with its places. */
const isAbsolute = (
  snapshot: InputInteractionArtifactSnapshot,
): snapshot is AbsoluteArtifactSnapshot => snapshot.places === undefined;

/**
 * `snapshot` with the rectangles of its hit regions, those of the commit it was published with: who
 * keeps it does not see a later scroll in it. They are built when somebody first reads them.
 */
export function absoluteArtifacts(
  snapshot: InputInteractionArtifactSnapshot,
): AbsoluteArtifactSnapshot {
  if (isAbsolute(snapshot)) return snapshot;
  const known = ABSOLUTE.get(snapshot);
  if (known !== undefined) return known;
  const { hitRegions: records, places, ...kept } = snapshot;
  let hitRegions: readonly HitRegion[] | undefined;
  const absolute = Object.freeze({
    ...kept,
    get hitRegions() {
      hitRegions ??= Object.freeze(records.map((region) => absoluteRegion(region, places)));
      return hitRegions;
    },
  });
  ABSOLUTE.set(snapshot, absolute);
  return absolute;
}
