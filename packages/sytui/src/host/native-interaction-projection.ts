import { alsoReplacing, patchedArray, sameEntries } from "../runtime/list-edit.ts";
import { positionIndex } from "../runtime/incremental-index.ts";
import { NativeEvidenceMemory } from "./native-evidence-memory.ts";
import { sameArtifactData } from "./interaction-artifact-sharing.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import {
  nodeKey,
  type NativeIdentityIndex,
  type NativeInteractionEvidence,
} from "./native-interaction-evidence.ts";
import {
  evidenceArrays,
  evidenceEdits,
  goneArtifactTargets,
  matchingArtifactRegion,
  sameModalScopes,
  samePlaces,
  type EvidenceArrays,
  type EvidenceEdits,
} from "./native-evidence-edits.ts";
import { projectedHitRegion } from "./native-interaction-hit-projection.ts";
import {
  isOffScreen,
  isScrollRevealable,
  scrollRevealableNodeIds,
  type PlacementsByNode,
  type ScreenSize,
} from "./native-interaction-reveal.ts";
import { artifactTarget, projectNativeModalFocusScopes } from "./native-modal-scope.ts";
import { PlacementList, placementsOf, regionsOf } from "./placement-list.ts";
import { placedByNode } from "./placement-items.ts";
import { changedVisibility } from "./placement-visibility.ts";
import type { NativeGeometryPlacement, NativeGeometryWitness } from "./native-geometry-model.ts";

export interface NativeProjection extends EvidenceArrays, Projected {
  readonly artifactFocusOrder: InputInteractionArtifactSnapshot["focusOrder"];
  /** The size of the screen, past whose edges a hidden node may be focused. */
  readonly screen: ScreenSize | undefined;
}

type ProjectedParts = Pick<
  InputInteractionArtifactSnapshot,
  "targets" | "focusOrder" | "hitRegions" | "focusScopes"
>;

interface Projected {
  readonly parts: ProjectedParts;
  /** The targets `parts` leaves enabled: the focus order and scopes were filtered through them. */
  readonly enabledTargetIds: ReadonlySet<string>;
  /** No placement names a modal scope, which the focus scopes would be ordered by. */
  readonly noModalScope: boolean;
}

const sameScreen = (left: ScreenSize | undefined, right: ScreenSize | undefined): boolean =>
  left?.columns === right?.columns && left?.rows === right?.rows;

export function projectNativeEvidence(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  expectedSession: string,
  index: NativeIdentityIndex,
  { projections } = new NativeEvidenceMemory(),
): InputInteractionArtifactSnapshot {
  const arrays = evidenceArrays(artifacts, evidence);
  const screen = evidence.commit.geometry?.witness;
  let parts = projections.find(
    (known) =>
      known.artifactTargets === arrays.artifactTargets &&
      known.artifactHitRegions === arrays.artifactHitRegions &&
      known.artifactFocusScopes === arrays.artifactFocusScopes &&
      known.artifactFocusOrder === artifacts.focusOrder &&
      known.targets === arrays.targets &&
      known.hitRegions === arrays.hitRegions &&
      known.focusCandidates === arrays.focusCandidates &&
      samePlaces(known.placements, arrays.placements) &&
      known.geometryHitRegions === arrays.geometryHitRegions &&
      sameScreen(known.screen, screen),
  )?.parts;
  if (parts === undefined) {
    const projected =
      patchProjection(artifacts, evidence, arrays, index, projections) ??
      projectNativeParts(artifacts, evidence, index);
    parts = projected.parts;
    projections.remember({
      ...arrays,
      ...projected,
      artifactFocusOrder: artifacts.focusOrder,
      screen,
    });
  }
  const { places: _, ...kept } = artifacts;
  // Without geometry the regions stay those of the last commit, and so does where they are.
  const places = arrays.placements?.places ?? artifacts.places;
  return Object.freeze({
    ...kept,
    ...parts,
    ...(places === undefined ? {} : { places }),
    sessionGeneration: expectedSession,
  });
}

function projectRegion(
  artifacts: InputInteractionArtifactSnapshot,
  index: NativeIdentityIndex,
  region: NonNullable<NativeInteractionEvidence["hitRegions"]>[number],
): InputInteractionArtifactSnapshot["hitRegions"][number] {
  const targetWitness = index.byNode.get(nodeKey(region.target.node));
  const ownerWitness = index.byNode.get(nodeKey(region.owner.node));
  if (targetWitness === undefined || ownerWitness === undefined)
    throw new Error("native hit region references an unregistered target");
  const original = matchingArtifactRegion(artifacts, targetWitness.node, ownerWitness.node);
  const targetArtifact = artifactTarget(artifacts, nodeKey(targetWitness.node));
  if (targetArtifact === undefined) {
    throw new Error("native hit region target is not in the semantic target map");
  }
  return projectedHitRegion(region, targetWitness, ownerWitness, original, targetArtifact);
}

const sameRegionFacts = (before: ProjectedTarget, after: ProjectedTarget): boolean =>
  before.layer === after.layer &&
  before.visible === after.visible &&
  before.pointerEvents === after.pointerEvents &&
  before.disabled === after.disabled;

/**
 * The projection of evidence that differs in a few entries from that of an earlier projection: the
 * targets and regions that are new, or whose placements changed what they show, are projected
 * alone, and the focus order and scopes only when what they read changed. `undefined` when more did:
 * a modal scope that opened, closed or changed, or another focus order under one.
 */
function patchProjection(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  arrays: EvidenceArrays,
  index: NativeIdentityIndex,
  projections: NativeEvidenceMemory["projections"],
): Projected | undefined {
  // The newest differs least.
  for (const base of projections.entries().toReversed()) {
    if (base.parts.hitRegions.length !== base.hitRegions?.length) continue;
    if (!sameScreen(base.screen, evidence.commit.geometry?.witness)) continue;
    const edits = evidenceEdits(arrays, base);
    if (edits === undefined || !sameModalScopes(base, arrays, edits)) continue;
    const gone = goneArtifactTargets(
      base.artifactTargets,
      artifacts,
      edits.artifactTargets,
      sameRegionFacts,
    );
    if (gone === undefined) continue;
    const projected = patchTargets(artifacts, evidence, base, edits, gone);
    if (projected === undefined) continue;
    const { enabledTargetIds, targets } = projected;
    const focusStays =
      enabledTargetIds === base.enabledTargetIds &&
      base.artifactFocusOrder === artifacts.focusOrder &&
      base.artifactFocusScopes === artifacts.focusScopes &&
      base.focusCandidates === evidence.focusCandidates;
    if (!focusStays && !base.noModalScope) continue;
    const focus = focusStays ? undefined : projectFocus(artifacts, evidence, enabledTargetIds);
    return {
      enabledTargetIds,
      parts: {
        targets,
        focusOrder:
          focus === undefined
            ? base.parts.focusOrder
            : sharedIfSame(
                sharedIfSame(focus.focusOrder, artifacts.focusOrder),
                base.parts.focusOrder,
              ),
        focusScopes:
          focus === undefined
            ? base.parts.focusScopes
            : sharedIfSame(
                sharedIfSame(Object.freeze(focus.focusScopes), artifacts.focusScopes),
                base.parts.focusScopes,
              ),
        hitRegions: patchRegions(artifacts, arrays, index, base, edits),
      },
      noModalScope: base.noModalScope,
    };
  }
  return undefined;
}

/** The regions of `base` with the new ones, and those that read a new semantic one, projected. */
function patchRegions(
  artifacts: InputInteractionArtifactSnapshot,
  { hitRegions: regions = [] }: EvidenceArrays,
  index: NativeIdentityIndex,
  base: NativeProjection,
  { regions: edit, regionPositions }: EvidenceEdits,
): ProjectedParts["hitRegions"] {
  const next = patchedArray(
    base.parts.hitRegions,
    alsoReplacing(edit, regionPositions),
    regionPositions.flatMap((position) => {
      const region = regions[position];
      return region === undefined ? [] : projectRegion(artifacts, index, region);
    }),
  );
  return sharedIfIdentical(next, artifacts.hitRegions, {
    projected: base.parts.hitRegions,
    artifacts: base.artifactHitRegions,
  });
}

/** A list as it was projected, and the semantic one it was projected from. */
interface ProjectedFrom<Entry> {
  readonly projected: readonly Entry[];
  readonly artifacts: readonly Entry[];
}

/**
 * `next`, or `previous` itself when projection left every entry of it. What `base` was made from the
 * same two lists was compared then.
 */
const sharedIfIdentical = <Entry>(
  next: readonly Entry[],
  previous: readonly Entry[],
  base: ProjectedFrom<Entry>,
): readonly Entry[] =>
  next !== previous &&
  (next !== base.projected || previous !== base.artifacts) &&
  sameEntries(next, previous)
    ? previous
    : next;

/** The focus order and scopes of `artifacts` with the targets that `enabledTargetIds` leaves. */
function projectFocus(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  enabledTargetIds: ReadonlySet<string>,
): Pick<ProjectedParts, "focusOrder" | "focusScopes"> {
  const directional = new Map<string, bigint>();
  for (const candidate of evidence.focusCandidates ?? []) {
    directional.set(
      `${candidate.source.node.toString(10)}:${candidate.direction}`,
      candidate.target.node,
    );
  }
  const focusScopes = artifacts.focusScopes.map((scope) => {
    const values: Record<string, bigint> = {};
    for (const [key, target] of [...Object.entries(scope.directional ?? {}), ...directional]) {
      const source = key.slice(0, key.lastIndexOf(":"));
      if (enabledTargetIds.has(source) && enabledTargetIds.has(target.toString(10))) {
        values[key] = target;
      }
    }
    return Object.freeze({
      ...scope,
      nodeIds: Object.freeze(
        scope.nodeIds.filter((nodeId) => enabledTargetIds.has(nodeId.toString(10))),
      ),
      ...(Object.keys(values).length === 0 ? {} : { directional: Object.freeze(values) }),
    });
  });
  return {
    focusScopes,
    focusOrder: Object.freeze(
      artifacts.focusOrder.filter((nodeId) => enabledTargetIds.has(nodeId.toString(10))),
    ),
  };
}

function projectNativeParts(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  index: NativeIdentityIndex,
): Projected {
  const nativeRegions = evidence.hitRegions;
  const projectedTargets = projectNativeTargets(artifacts, evidence);
  const { enabledTargetIds, targets } = projectedTargets;
  const hitRegions =
    nativeRegions === undefined
      ? artifacts.hitRegions
      : nativeRegions.map((region) => projectRegion(artifacts, index, region));
  const focus = projectFocus(artifacts, evidence, enabledTargetIds);
  const focusScopes =
    evidence.commit.geometry === undefined
      ? focus.focusScopes
      : projectNativeModalFocusScopes(focus.focusScopes, targets, evidence.commit.geometry);
  const placements = placementsOf(evidence.commit.geometry);
  // Unchanged parts keep the published objects so a steady scene republishes in O(parts).
  return {
    enabledTargetIds,
    noModalScope: placements?.items.hasModalScope() === false,
    parts: {
      targets: sharedIfSame(targets, artifacts.targets),
      focusOrder: sharedIfSame(focus.focusOrder, artifacts.focusOrder),
      hitRegions: sharedIfSame(Object.freeze(hitRegions), artifacts.hitRegions),
      focusScopes: sharedIfSame(Object.freeze(focusScopes), artifacts.focusScopes),
    },
  };
}

function sharedIfSame<Value extends readonly unknown[]>(next: Value, previous: Value): Value {
  return sameArtifactData(next, previous) ? previous : next;
}

interface RenderProjection {
  readonly projected: InputInteractionArtifactSnapshot;
  readonly evidence: NativeInteractionEvidence;
  prepared: InputInteractionArtifactSnapshot | null;
}

const renderProjections = new WeakMap<object, RenderProjection>();

/** Whether projection left every part of `artifacts` as it was, and where it was. */
export function sameProjectedParts(
  projected: InputInteractionArtifactSnapshot,
  artifacts: InputInteractionArtifactSnapshot,
): boolean {
  const { places } = projected;
  return (
    (places === artifacts.places ||
      (places !== undefined && artifacts.places?.sameAs(places) === true)) &&
    projected.targets === artifacts.targets &&
    projected.focusOrder === artifacts.focusOrder &&
    projected.hitRegions === artifacts.hitRegions &&
    projected.focusScopes === artifacts.focusScopes
  );
}

/** Notes the snapshot a render of `host` projected from `evidence`, before the host prepares it. */
export function stageRenderProjection(
  host: object,
  projected: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
): void {
  renderProjections.set(host, { projected, evidence, prepared: null });
}

/** Notes `prepared` as the host's copy of the staged `projected`, which its render commits. */
export function adoptRenderProjection(
  host: object,
  projected: InputInteractionArtifactSnapshot,
  prepared: InputInteractionArtifactSnapshot,
): void {
  const staged = renderProjections.get(host);
  if (staged?.projected === projected) staged.prepared = prepared;
}

/**
 * Whether `artifacts` already is the projection of `evidence`: the render that committed these
 * parts projected them from the same native arrays, so projecting again would rebuild them.
 */
export function isRenderProjection(
  host: object,
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
): boolean {
  const staged = renderProjections.get(host);
  if (staged === undefined || staged.prepared === null) return false;
  const geometry = evidence.commit.geometry;
  const known = staged.evidence.commit.geometry;
  return (
    sameProjectedParts(staged.prepared, artifacts) &&
    staged.evidence.targets === evidence.targets &&
    staged.evidence.hitRegions === evidence.hitRegions &&
    staged.evidence.focusCandidates === evidence.focusCandidates &&
    samePlaces(placementsOf(known), placementsOf(geometry)) &&
    sameScreen(known?.witness, geometry?.witness) &&
    regionsOf(known) === regionsOf(geometry)
  );
}

const NO_PLACEMENTS = PlacementList.of(Object.freeze([]));

/** The placements of one commit by their nodes, each built when it is read. */
interface CommitPlacements extends PlacementsByNode {
  readonly size: number;
}

function placementsByNode(placements: PlacementList): CommitPlacements {
  const index = placedByNode(placements.items);
  return {
    size: index.size,
    get: (node) => {
      const position = index.positionOf(node);
      return position === undefined ? undefined : placements.at(position);
    },
    *[Symbol.iterator]() {
      for (const [node] of index) {
        const placement = this.get(node);
        if (placement !== undefined) yield [node, placement];
      }
    },
  };
}

type ProjectedTarget = InputInteractionArtifactSnapshot["targets"][number];

interface ProjectedTargets {
  readonly enabledTargetIds: ReadonlySet<string>;
  readonly targets: readonly ProjectedTarget[];
}

/** What the native placement of `target`, if any, leaves of it: whether it shows and may focus. */
function projectTarget(
  target: ProjectedTarget,
  placement: NativeGeometryPlacement | undefined,
  revealable: boolean,
  screen: NativeGeometryWitness | undefined,
  placementCount: number,
): ProjectedTarget {
  if (placement === undefined) {
    return placementCount > 0 && (target.focusable || target.visible)
      ? Object.freeze({ ...target, focusable: false, visible: false })
      : target;
  }
  // A node a scroll owner merely clipped stays focusable (focusing it reveals it), and so does
  // one that is off the screen altogether.
  if (revealable || (screen !== undefined && isOffScreen(placement.rect, screen)))
    return target.visible ? target : Object.freeze({ ...target, visible: true });
  const focusable = target.focusable && placement.visible;
  return focusable === target.focusable && placement.visible === target.visible
    ? target
    : Object.freeze({ ...target, focusable, visible: placement.visible });
}

const isEnabledTarget = (target: ProjectedTarget): boolean =>
  target.focusable && !target.disabled && target.visible;

function projectNativeTargets(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
): ProjectedTargets {
  const placements = placementsByNode(placementsOf(evidence.commit.geometry) ?? NO_PLACEMENTS);
  const revealable = scrollRevealableNodeIds(placements);
  const targets = Object.freeze(
    artifacts.targets.map((target) => {
      const node = target.nodeId.toString(10);
      return projectTarget(
        target,
        placements.get(node),
        revealable.has(node),
        evidence.commit.geometry?.witness,
        placements.size,
      );
    }),
  );
  const enabledTargetIds = new Set(
    targets.filter(isEnabledTarget).map((target) => target.nodeId.toString(10)),
  );
  return Object.freeze({ enabledTargetIds, targets });
}

const targetPositions = positionIndex(
  (targets: readonly ProjectedTarget[], position) => targets[position],
  (target) => target.nodeId.toString(10),
  true,
);

/**
 * The projected targets of `base` with those an edit brought, and those whose placements changed
 * what they show, projected anew; `gone` are the nodes without a target now. `undefined` when a
 * placement changed more than that, or nodes name two placements or none do.
 */
function patchTargets(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  base: NativeProjection,
  edits: EvidenceEdits,
  gone: readonly bigint[],
): ProjectedTargets | undefined {
  const placements = placementsOf(evidence.commit.geometry);
  if (placements === undefined || base.placements === undefined) return undefined;
  if ((placements.length === 0) !== (base.placements.length === 0)) return undefined;
  const screen = evidence.commit.geometry?.witness;
  const byNode = placementsByNode(placements);
  if (byNode.size !== placements.length) return undefined;
  const nodes = changedVisibility(
    { before: base.placements, after: placements, edit: edits.placements },
    screen,
  );
  if (nodes === undefined) return undefined;
  const positions = targetPositions(artifacts.targets);
  const shown = [...new Set(nodes)].flatMap((node) => positions.positionOf(node) ?? []);
  const edit = alsoReplacing(
    edits.artifactTargets,
    shown.toSorted((a, b) => a - b),
  );
  const entries = edit.fresh.flatMap(
    (position) => projectedAt(artifacts.targets[position], byNode, screen) ?? [],
  );
  // A target that shows as before stays the same record.
  const held = new Map(
    edit.gone.flatMap((position) => {
      const target = base.parts.targets[position];
      return target === undefined ? [] : [[target.nodeId, target] as const];
    }),
  );
  const kept = entries.map((entry) => {
    const before = held.get(entry.nodeId);
    return before !== undefined && sameArtifactData(before, entry) ? before : entry;
  });
  return {
    enabledTargetIds: patchEnabled(base.enabledTargetIds, kept, gone),
    targets: sharedIfIdentical(patchedArray(base.parts.targets, edit, kept), artifacts.targets, {
      projected: base.parts.targets,
      artifacts: base.artifactTargets,
    }),
  };
}

function projectedAt(
  target: ProjectedTarget | undefined,
  placements: CommitPlacements,
  screen: NativeGeometryWitness | undefined,
): ProjectedTarget | undefined {
  if (target === undefined) return undefined;
  const placement = placements.get(target.nodeId.toString(10));
  const revealable = placement !== undefined && isScrollRevealable(placement, placements);
  return projectTarget(target, placement, revealable, screen, placements.size);
}

/** `enabled` itself while none of `targets` joins or leaves it and none of `gone` was in it. */
function patchEnabled(
  enabled: ReadonlySet<string>,
  targets: readonly ProjectedTarget[],
  gone: readonly bigint[],
): ReadonlySet<string> {
  const left = gone.map((node) => node.toString(10)).filter((node) => enabled.has(node));
  const turned = targets.filter(
    (target) => isEnabledTarget(target) !== enabled.has(target.nodeId.toString(10)),
  );
  if (left.length + turned.length === 0) return enabled;
  const next = new Set(enabled);
  for (const node of left) next.delete(node);
  for (const target of turned) {
    if (isEnabledTarget(target)) next.add(target.nodeId.toString(10));
    else next.delete(target.nodeId.toString(10));
  }
  return next;
}
