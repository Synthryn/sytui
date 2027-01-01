import { patchedPositions, recordArrayPatch, rewrittenPositions } from "../runtime/array-patch.ts";
import { positionIndex } from "./incremental-index.ts";
import { RecentMemo } from "./recent-memo.ts";
import { sameArtifactData } from "./interaction-artifact-sharing.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import {
  matchingArtifactRegion,
  nodeKey,
  replacedOrSame,
  type NativeIdentityIndex,
  type NativeInteractionEvidence,
} from "./native-interaction-evidence.ts";
import { projectedHitRegion } from "./native-interaction-hit-projection.ts";
import { carryRegionPairs, regionsReadingArtifacts } from "./native-region-pairs.ts";
import {
  isOffScreen,
  isScrollRevealable,
  revealsClipped,
  scrollRevealableNodeIds,
} from "./native-interaction-reveal.ts";
import { artifactTarget, projectNativeModalFocusScopes } from "./native-modal-scope.ts";
import type { NativeGeometryWitness } from "./native-geometry-model.ts";
import type { NativeInteractionGeometry } from "./native.ts";

interface NativeProjection {
  readonly artifactTargets: InputInteractionArtifactSnapshot["targets"];
  readonly artifactHitRegions: InputInteractionArtifactSnapshot["hitRegions"];
  readonly artifactFocusScopes: InputInteractionArtifactSnapshot["focusScopes"];
  readonly artifactFocusOrder: InputInteractionArtifactSnapshot["focusOrder"];
  readonly hitRegions: NativeInteractionEvidence["hitRegions"];
  readonly focusCandidates: NativeInteractionEvidence["focusCandidates"];
  readonly placements: NativeInteractionGeometry["placements"] | undefined;
  readonly geometryHitRegions: NativeInteractionGeometry["hitRegions"] | undefined;
  readonly byNode: NativeIdentityIndex["byNode"];
  readonly parts: ProjectedParts;
  /** The targets `parts` leaves enabled: the focus order and scopes were filtered through them. */
  readonly enabledTargetIds: ReadonlySet<string>;
  /** No placement names a modal scope, so replacing a few placements cannot reorder focus scopes. */
  readonly noModalScope: boolean;
}

type ProjectedParts = Pick<
  InputInteractionArtifactSnapshot,
  "targets" | "focusOrder" | "hitRegions" | "focusScopes"
>;

interface Projected {
  readonly parts: ProjectedParts;
  readonly enabledTargetIds: ReadonlySet<string>;
  readonly noModalScope: boolean;
}

const recentProjections = new RecentMemo<NativeProjection>(4);

export function projectNativeEvidence(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  expectedSession: string,
  index: NativeIdentityIndex,
): InputInteractionArtifactSnapshot {
  const placements = evidence.commit.geometry?.placements;
  const geometryHitRegions = evidence.commit.geometry?.hitRegions;
  let parts = recentProjections.find(
    (known) =>
      known.artifactTargets === artifacts.targets &&
      known.artifactHitRegions === artifacts.hitRegions &&
      known.artifactFocusScopes === artifacts.focusScopes &&
      known.artifactFocusOrder === artifacts.focusOrder &&
      known.hitRegions === evidence.hitRegions &&
      known.focusCandidates === evidence.focusCandidates &&
      known.placements === placements &&
      known.geometryHitRegions === geometryHitRegions &&
      known.byNode === index.byNode,
  )?.parts;
  if (parts === undefined) {
    const projected =
      patchProjection(artifacts, evidence, index, placements, geometryHitRegions) ??
      projectNativeParts(artifacts, evidence, index);
    parts = projected.parts;
    recentProjections.remember({
      artifactTargets: artifacts.targets,
      artifactHitRegions: artifacts.hitRegions,
      artifactFocusScopes: artifacts.focusScopes,
      artifactFocusOrder: artifacts.focusOrder,
      hitRegions: evidence.hitRegions,
      focusCandidates: evidence.focusCandidates,
      placements,
      geometryHitRegions,
      byNode: index.byNode,
      parts,
      enabledTargetIds: projected.enabledTargetIds,
      noModalScope: projected.noModalScope,
    });
  }
  return Object.freeze({ ...artifacts, ...parts, sessionGeneration: expectedSession });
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
  const original = matchingArtifactRegion(artifacts, targetWitness, ownerWitness);
  const targetArtifact = artifactTarget(artifacts, nodeKey(targetWitness.node));
  if (targetArtifact === undefined) {
    throw new Error("native hit region target is not in the semantic target map");
  }
  return projectedHitRegion(region, targetWitness, ownerWitness, original, targetArtifact);
}

/**
 * The nodes whose placement at `positions` shows differently than `before` did, which is all the
 * projection of targets reads of a replaced placement that kept its place in the tree and the scroll
 * owners it is revealed through. `undefined` when a replaced placement changed more than that.
 */
function changedVisibility(
  before: NonNullable<NativeProjection["placements"]>,
  after: NativeInteractionGeometry["placements"],
  positions: readonly number[],
): readonly string[] | undefined {
  const nodes: string[] = [];
  for (const position of positions) {
    const was = before[position];
    const now = after[position];
    if (
      was === undefined ||
      now === undefined ||
      was.node !== now.node ||
      was.owner !== now.owner ||
      (now.modalScope !== undefined && now.modalScope !== null) ||
      revealsClipped(was) !== revealsClipped(now)
    ) {
      return undefined;
    }
    if (was.visible !== now.visible) nodes.push(now.node);
  }
  return nodes;
}

/** The targets of `base` as the placements replaced at `positions` leave them; `undefined` when more changed. */
function patchedTargetsFor(
  artifacts: InputInteractionArtifactSnapshot,
  placements: NativeInteractionGeometry["placements"],
  base: NativeProjection,
  before: NonNullable<NativeProjection["placements"]>,
  positions: readonly number[],
  screen: NativeGeometryWitness | undefined,
): ProjectedTargets | undefined {
  const shown = changedVisibility(before, placements, positions);
  if (shown === undefined) return undefined;
  return shown.length === 0
    ? { enabledTargetIds: base.enabledTargetIds, targets: base.parts.targets }
    : patchTargets(artifacts, placements, base, shown, screen);
}

/** The most replaced entries projected one by one before the whole snapshot is projected again. */
const MAX_PATCHED_PROJECTIONS = 1024;

/**
 * The projection of evidence that only replaced hit regions and placements, of an earlier
 * projection under the same targets, scopes and witnesses, when the semantic hit regions replaced
 * a few too: the focus order and scopes stand, the targets of placements that came into or left
 * view are projected again, and so are the regions that read a replaced one. `undefined` when
 * more moved.
 */
function patchProjection(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  index: NativeIdentityIndex,
  placements: NativeInteractionGeometry["placements"] | undefined,
  geometryHitRegions: NativeInteractionGeometry["hitRegions"] | undefined,
): Projected | undefined {
  const regions = evidence.hitRegions;
  if (placements === undefined || regions === undefined) return undefined;
  for (const base of recentProjections.entries()) {
    if (
      !base.noModalScope ||
      base.placements === undefined ||
      base.hitRegions === undefined ||
      base.artifactTargets !== artifacts.targets ||
      base.artifactFocusScopes !== artifacts.focusScopes ||
      base.artifactFocusOrder !== artifacts.focusOrder ||
      base.focusCandidates !== evidence.focusCandidates ||
      base.byNode !== index.byNode
    ) {
      continue;
    }
    // A placement that only moved shows as it did and keeps its place in the tree.
    const placementPositions = rewrittenPositions(placements, base.placements);
    const regionPositions = patchedPositions(regions, base.hitRegions);
    if (regionPositions !== undefined) carryRegionPairs(regions, base.hitRegions);
    const readingArtifacts = regionsReadingArtifacts(
      regions,
      base.artifactHitRegions,
      artifacts.hitRegions,
    );
    const geometryRegions = replacedOrSame(geometryHitRegions, base.geometryHitRegions);
    if (
      placementPositions === undefined ||
      regionPositions === undefined ||
      readingArtifacts === undefined ||
      geometryRegions === undefined
    ) {
      continue;
    }
    const projectedTargets = patchedTargetsFor(
      artifacts,
      placements,
      base,
      base.placements,
      placementPositions,
      evidence.commit.geometry?.witness,
    );
    if (projectedTargets === undefined) continue;
    const published = base.parts.hitRegions;
    if (published.length !== regions.length) continue;
    const reproject = new Set([...regionPositions, ...readingArtifacts]);
    if (reproject.size > MAX_PATCHED_PROJECTIONS) continue;
    const parts = { ...base.parts, targets: projectedTargets.targets };
    if (reproject.size === 0) {
      return { enabledTargetIds: projectedTargets.enabledTargetIds, parts, noModalScope: true };
    }
    const next = [...published];
    for (const position of reproject) {
      const region = regions[position];
      if (region === undefined) return undefined;
      next[position] = projectRegion(artifacts, index, region);
    }
    // Equal to the semantic regions at every position that moved: the snapshot keeps its own array.
    const moved = new Set([
      ...reproject,
      ...(patchedPositions(artifacts.hitRegions, base.artifactHitRegions) ?? []),
    ]);
    const sharesArtifacts =
      published === base.artifactHitRegions &&
      [...moved].every((position) => next[position] === artifacts.hitRegions[position]);
    const hitRegions = sharesArtifacts ? artifacts.hitRegions : Object.freeze(next);
    if (!sharesArtifacts)
      recordArrayPatch(
        hitRegions,
        published,
        [...reproject].toSorted((a, b) => a - b),
      );
    return {
      enabledTargetIds: projectedTargets.enabledTargetIds,
      parts: { ...parts, hitRegions },
      // `base` has none, and a replaced placement that names one is not patched.
      noModalScope: true,
    };
  }
  return undefined;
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
  const directional = new Map<string, bigint>();
  for (const candidate of evidence.focusCandidates ?? []) {
    directional.set(
      `${candidate.source.node.toString(10)}:${candidate.direction}`,
      candidate.target.node,
    );
  }
  const projectedFocusScopes = artifacts.focusScopes.map((scope) => {
    const values: Record<string, bigint> = {};
    for (const [key, target] of Object.entries(scope.directional ?? {})) {
      const source = key.slice(0, key.lastIndexOf(":"));
      if (enabledTargetIds.has(source) && enabledTargetIds.has(target.toString(10))) {
        values[key] = target;
      }
    }
    for (const [key, target] of directional) {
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
  const focusScopes =
    evidence.commit.geometry === undefined
      ? Object.freeze(projectedFocusScopes)
      : projectNativeModalFocusScopes(projectedFocusScopes, targets, evidence.commit.geometry);
  const placements = evidence.commit.geometry?.placements;
  // Unchanged parts keep the published objects so a steady scene republishes in O(parts).
  return {
    enabledTargetIds,
    noModalScope:
      placements !== undefined &&
      !placements.some(
        (placement) => placement.modalScope !== undefined && placement.modalScope !== null,
      ),
    parts: {
      targets: sharedIfSame(targets, artifacts.targets),
      focusOrder: sharedIfSame(
        Object.freeze(
          artifacts.focusOrder.filter((nodeId) => enabledTargetIds.has(nodeId.toString(10))),
        ),
        artifacts.focusOrder,
      ),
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
  prepared: ProjectedParts | null;
}

const renderProjections = new WeakMap<object, RenderProjection>();

/** Whether projection left every part of `artifacts` as it was. */
export function sameProjectedParts(projected: ProjectedParts, artifacts: ProjectedParts): boolean {
  return (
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
    known?.placements === geometry?.placements &&
    known?.hitRegions === geometry?.hitRegions
  );
}

const NO_PLACEMENTS: NativeInteractionGeometry["placements"] = Object.freeze([]);
// The last placement of a node wins, as when the map was filled in order.
const geometryPlacements = positionIndex(
  (placement: NativeInteractionGeometry["placements"][number]) => placement.node,
  false,
);

type ProjectedTarget = InputInteractionArtifactSnapshot["targets"][number];

interface ProjectedTargets {
  readonly enabledTargetIds: ReadonlySet<string>;
  readonly targets: readonly ProjectedTarget[];
}

/** What the native placement of `target`, if any, leaves of it: whether it shows and may focus. */
function projectTarget(
  target: ProjectedTarget,
  placement: NativeInteractionGeometry["placements"][number] | undefined,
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
  if (revealable || (screen !== undefined && isOffScreen(placement, screen)))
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
  const placements = geometryPlacements(evidence.commit.geometry?.placements ?? NO_PLACEMENTS);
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

const targetPositionsByArtifacts = new WeakMap<
  readonly ProjectedTarget[],
  ReadonlyMap<string, number> | null
>();

/** Where each target sits in `targets`; `null` when a node names two of them. */
function targetPositions(targets: readonly ProjectedTarget[]): ReadonlyMap<string, number> | null {
  let positions = targetPositionsByArtifacts.get(targets);
  if (positions === undefined) {
    const found = new Map(targets.map((target, at) => [target.nodeId.toString(10), at] as const));
    positions = found.size === targets.length ? found : null;
    targetPositionsByArtifacts.set(targets, positions);
  }
  return positions;
}

/**
 * The projected targets of `base` with the targets of `nodes`, whose placements changed what they
 * show, projected again. `undefined` when one would join or leave the enabled set, which
 * the focus order and scopes read, or when targets cannot be found by node.
 */
function patchTargets(
  artifacts: InputInteractionArtifactSnapshot,
  placements: NativeInteractionGeometry["placements"],
  base: NativeProjection,
  nodes: readonly string[],
  screen: NativeGeometryWitness | undefined,
): ProjectedTargets | undefined {
  const positions = targetPositions(artifacts.targets);
  if (positions === null || base.parts.targets.length !== artifacts.targets.length) {
    return undefined;
  }
  const byNode = geometryPlacements(placements);
  const next = [...base.parts.targets];
  const replaced: number[] = [];
  for (const node of nodes) {
    const at = positions.get(node);
    const source = at === undefined ? undefined : artifacts.targets[at];
    const held = at === undefined ? undefined : next[at];
    if (at === undefined || source === undefined || held === undefined) continue;
    const placement = byNode.get(node);
    const projected = projectTarget(
      source,
      placement,
      placement !== undefined && isScrollRevealable(placement, byNode),
      screen,
      byNode.size,
    );
    if (projected.focusable === held.focusable && projected.visible === held.visible) continue;
    if (isEnabledTarget(projected) !== isEnabledTarget(held)) return undefined;
    next[at] = projected;
    replaced.push(at);
  }
  if (replaced.length === 0) {
    return { enabledTargetIds: base.enabledTargetIds, targets: base.parts.targets };
  }
  const targets = Object.freeze(next);
  recordArrayPatch(
    targets,
    base.parts.targets,
    replaced.toSorted((a, b) => a - b),
  );
  return { enabledTargetIds: base.enabledTargetIds, targets };
}
