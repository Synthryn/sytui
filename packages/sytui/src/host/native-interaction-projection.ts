import { incrementalIndex } from "./incremental-index.ts";
import { RecentMemo } from "./recent-memo.ts";
import { sameArtifactData } from "./interaction-artifact-sharing.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import {
  matchingArtifactRegion,
  nodeKey,
  type NativeIdentityIndex,
  type NativeInteractionEvidence,
} from "./native-interaction-evidence.ts";
import { projectedHitRegion } from "./native-interaction-hit-projection.ts";
import { scrollRevealableNodeIds } from "./native-interaction-reveal.ts";
import { artifactTarget, projectNativeModalFocusScopes } from "./native-modal-scope.ts";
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
}

type ProjectedParts = Pick<
  InputInteractionArtifactSnapshot,
  "targets" | "focusOrder" | "hitRegions" | "focusScopes"
>;

const recentProjections = new RecentMemo<NativeProjection>(4);

/** Project only native geometry into a TS artifact; semantic policy stays intact. */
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
    parts = projectNativeParts(artifacts, evidence, index);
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
    });
  }
  return Object.freeze({ ...artifacts, ...parts, sessionGeneration: expectedSession });
}

function projectNativeParts(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  index: NativeIdentityIndex,
): ProjectedParts {
  const nativeRegions = evidence.hitRegions;
  const projectedTargets = projectNativeTargets(artifacts, evidence);
  const { enabledTargetIds, targets } = projectedTargets;
  const hitRegions =
    nativeRegions === undefined
      ? artifacts.hitRegions
      : nativeRegions.map((region) => {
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
        });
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
  // Unchanged parts keep the published objects so a steady scene republishes in O(parts).
  return {
    targets: sharedIfSame(targets, artifacts.targets),
    focusOrder: sharedIfSame(
      Object.freeze(
        artifacts.focusOrder.filter((nodeId) => enabledTargetIds.has(nodeId.toString(10))),
      ),
      artifacts.focusOrder,
    ),
    hitRegions: sharedIfSame(Object.freeze(hitRegions), artifacts.hitRegions),
    focusScopes: sharedIfSame(Object.freeze(focusScopes), artifacts.focusScopes),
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
const geometryPlacements = incrementalIndex(
  (placement: NativeInteractionGeometry["placements"][number]) => placement.node,
  (placement) => placement,
  false,
);

function projectNativeTargets(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
): {
  readonly enabledTargetIds: ReadonlySet<string>;
  readonly targets: readonly InputInteractionArtifactSnapshot["targets"][number][];
} {
  const placements = geometryPlacements(evidence.commit.geometry?.placements ?? NO_PLACEMENTS);
  const revealable = scrollRevealableNodeIds(placements);
  const targets = Object.freeze(
    artifacts.targets.map((target) => {
      const placement = placements.get(target.nodeId.toString(10));
      if (placement === undefined) {
        return placements.size > 0 && (target.focusable || target.visible)
          ? Object.freeze({ ...target, focusable: false, visible: false })
          : target;
      }
      // A node a scroll owner merely clipped stays focusable: focusing it reveals it.
      if (revealable.has(target.nodeId.toString(10))) {
        return target.visible ? target : Object.freeze({ ...target, visible: true });
      }
      const focusable = target.focusable && placement.visible;
      return focusable === target.focusable && placement.visible === target.visible
        ? target
        : Object.freeze({ ...target, focusable, visible: placement.visible });
    }),
  );
  const enabledTargetIds = new Set(
    targets
      .filter((target) => target.focusable && !target.disabled && target.visible)
      .map((target) => target.nodeId.toString(10)),
  );
  return Object.freeze({ enabledTargetIds, targets });
}
