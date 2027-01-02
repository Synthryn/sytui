import { departures, isSame, listEdit, MAX_EDITED, type ListEdit } from "../runtime/list-edit.ts";
import { incrementalIndex, positionIndex } from "../runtime/incremental-index.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import type { NativeInteractionEvidence } from "./native-interaction-evidence.ts";
import { artifactTarget, artifactTargetsByNode } from "./native-modal-scope.ts";
import {
  placementsOf,
  regionsOf,
  type HitRegionRecord,
  type PlacementList,
} from "./placement-list.ts";

type Artifacts = InputInteractionArtifactSnapshot;
type ArtifactRegion = Artifacts["hitRegions"][number];
type EvidenceRegions = NonNullable<NativeInteractionEvidence["hitRegions"]>;

/** The arrays evidence and the semantic snapshot it belongs to are read from. */
export interface EvidenceArrays {
  readonly artifactTargets: Artifacts["targets"];
  readonly artifactHitRegions: Artifacts["hitRegions"];
  readonly artifactFocusScopes: Artifacts["focusScopes"];
  readonly targets: NativeInteractionEvidence["targets"];
  readonly hitRegions: NativeInteractionEvidence["hitRegions"];
  readonly focusCandidates: NativeInteractionEvidence["focusCandidates"];
  readonly placements: PlacementList | undefined;
  readonly geometryHitRegions: readonly HitRegionRecord[] | undefined;
}

type Placements = EvidenceArrays["placements"];

/** Whether two commits hold the same placements, be it in other places: nothing but a scroll. */
export const sameRecords = (known: Placements, next: Placements): boolean =>
  known?.items === next?.items;

/** Whether everything stands where it stood, too. */
export const samePlaces = (known: Placements, next: Placements): boolean =>
  known === next ||
  (known !== undefined &&
    next !== undefined &&
    known.items === next.items &&
    known.places.sameAs(next.places));

/**
 * Whether the semantic snapshot is a producer's, which has no hit regions, or a projected one. What
 * is read from one says nothing about the other.
 */
export const isProduced = ({ artifactHitRegions }: EvidenceArrays): boolean =>
  artifactHitRegions.length === 0;

export function evidenceArrays(
  artifacts: Artifacts,
  evidence: NativeInteractionEvidence,
): EvidenceArrays {
  const geometry = evidence.commit.geometry;
  return {
    artifactTargets: artifacts.targets,
    artifactHitRegions: artifacts.hitRegions,
    artifactFocusScopes: artifacts.focusScopes,
    targets: evidence.targets,
    hitRegions: evidence.hitRegions,
    focusCandidates: evidence.focusCandidates,
    placements: placementsOf(geometry),
    geometryHitRegions: regionsOf(geometry),
  };
}

/** How the arrays of one commit came from those of an earlier one. */
export interface EvidenceEdits {
  readonly artifactTargets: ListEdit;
  /** One that only moved keeps its identity and scope, and is not named: what shows of it may differ. */
  readonly placements: ListEdit;
  readonly geometryRegions: ListEdit;
  readonly regions: ListEdit;
  /** The positions of the later regions that are new or read a semantic region that is. */
  readonly regionPositions: readonly number[];
}

const MISSING: readonly never[] = Object.freeze([]);

/** `undefined` when more changed than is worth following entry by entry. */
export function evidenceEdits(
  next: EvidenceArrays,
  base: EvidenceArrays,
): EvidenceEdits | undefined {
  const { hitRegions, placements } = next;
  if (
    hitRegions === undefined ||
    base.hitRegions === undefined ||
    placements === undefined ||
    base.placements === undefined ||
    isProduced(next) !== isProduced(base) ||
    (next.geometryHitRegions === undefined) !== (base.geometryHitRegions === undefined)
  ) {
    return undefined;
  }
  const artifactTargets = listEdit(next.artifactTargets, base.artifactTargets);
  const moved = listEdit(placements.items, base.placements.items, true);
  const geometryRegions = listEdit(
    next.geometryHitRegions ?? MISSING,
    base.geometryHitRegions ?? MISSING,
  );
  const regions = listEdit(hitRegions, base.hitRegions);
  const reading = regionsReadingArtifacts(
    hitRegions,
    base.artifactHitRegions,
    next.artifactHitRegions,
  );
  if (
    artifactTargets === undefined ||
    moved === undefined ||
    geometryRegions === undefined ||
    regions === undefined ||
    reading === undefined
  ) {
    return undefined;
  }
  const regionPositions = [...new Set([...regions.fresh, ...reading])].toSorted((a, b) => a - b);
  const named =
    artifactTargets.gone.length +
    artifactTargets.fresh.length +
    moved.gone.length +
    moved.fresh.length +
    geometryRegions.fresh.length +
    regionPositions.length;
  return named > MAX_EDITED * 2
    ? undefined
    : { artifactTargets, placements: moved, geometryRegions, regions, regionPositions };
}

/**
 * Whether what came stands in the same modal scopes, and there at the same level, as what went: the
 * scopes, what is in each and which one is on top are then as they were.
 */
export function sameModalScopes(
  base: EvidenceArrays,
  next: EvidenceArrays,
  { placements, geometryRegions }: EvidenceEdits,
): boolean {
  return (
    sameNames(
      scopedPlacements(base.placements, placements.gone),
      scopedPlacements(next.placements, placements.fresh),
    ) &&
    sameNames(
      scopedRegions(base.geometryHitRegions, geometryRegions.gone),
      scopedRegions(next.geometryHitRegions, geometryRegions.fresh),
    )
  );
}

const sameNames = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
  left.size === right.size && [...left].every((name) => right.has(name));

const scopedPlacements = (list: Placements, positions: readonly number[]): ReadonlySet<string> =>
  new Set(
    positions.flatMap((position) => {
      const placement = list?.identityAt(position);
      const scope = placement?.modalScope;
      if (placement === undefined || scope === undefined || scope === null) return [];
      const { node, zIndex, sourceOrder, isOverlay, backdrop = false } = placement;
      const level = `${zIndex}/${sourceOrder}/${isOverlay && backdrop}`;
      return `${node}/${scope.node}:${scope.generation}/${level}`;
    }),
  );

const scopedRegions = (
  regions: EvidenceArrays["geometryHitRegions"],
  positions: readonly number[],
): ReadonlySet<string> =>
  new Set(
    positions.flatMap((position) => {
      const region = regions?.[position];
      const scope = region?.modalScope;
      if (region === undefined || scope === undefined || scope === null) return [];
      return `${region.target.node}/${region.owner.node}/${scope.node}:${scope.generation}`;
    }),
  );

/**
 * The nodes of the semantic targets an edit took out for good. `undefined` when `same` does not
 * hold for one that was replaced, or a node names two targets.
 */
export function goneArtifactTargets(
  base: Artifacts["targets"],
  artifacts: Artifacts,
  edit: ListEdit,
  same: (before: Artifacts["targets"][number], after: Artifacts["targets"][number]) => boolean,
): readonly bigint[] | undefined {
  if (artifactTargetsByNode(artifacts.targets).size !== artifacts.targets.length) return undefined;
  const { gone, changed } = departures(
    base,
    edit,
    ({ nodeId }) => nodeId,
    (node) => artifactTarget(artifacts, node.toString(10)),
    same,
  );
  return changed.length > 0 ? undefined : gone;
}

// The first region of each target/owner pair, as `Array.find` would match it.
const artifactRegionsByPair = incrementalIndex(
  (region: ArtifactRegion) => `${region.targetId}/${region.ownerId}`,
  (region) => region,
  true,
);

export function matchingArtifactRegion(
  artifacts: Artifacts,
  target: bigint,
  owner: bigint,
): ArtifactRegion | undefined {
  // The producer's snapshot has none, and its turn would take the index from the projected one.
  return artifacts.hitRegions.length === 0
    ? undefined
    : artifactRegionsByPair(artifacts.hitRegions).get(`${target}/${owner}`);
}

// Where the native region of each target/owner pair sits.
const regionsByPair = positionIndex(
  (regions: EvidenceRegions, position) => regions[position],
  (region) => `${region.target.node}/${region.owner.node}`,
  true,
);

/**
 * The positions of the native `regions` that read a semantic hit region by which `after` differs
 * from `before`: those of the same target/owner pair. `undefined` when the semantic arrays differ
 * in more than a few records or pairs repeat, so any region may read a changed one.
 */
function regionsReadingArtifacts(
  regions: EvidenceRegions,
  before: Artifacts["hitRegions"],
  after: Artifacts["hitRegions"],
): readonly number[] | undefined {
  const edit = listEdit(after, before);
  if (edit === undefined) return undefined;
  if (isSame(edit)) return [];
  const pairs = regionsByPair(regions);
  if (pairs.size !== regions.length) return undefined;
  const changed = [
    ...edit.gone.map((position) => before[position]),
    ...edit.fresh.map((position) => after[position]),
  ];
  return changed.flatMap((region) =>
    region === undefined ? [] : (pairs.positionOf(`${region.targetId}/${region.ownerId}`) ?? []),
  );
}
