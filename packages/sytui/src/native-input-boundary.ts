import type {
  InputInteractionArtifactSnapshot,
  NativeCommitEvidence,
  NativeInteractionEvidence,
  NativeInteractionFocusCandidate,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
} from "@sytui/host-node";

export const MAX_NATIVE_INPUT_ADMISSIONS = 4_096;

function target(commit: NativeCommitEvidence, node: bigint): NativeInteractionTarget {
  return Object.freeze({
    session: BigInt(commit.sessionGeneration),
    node,
    generation: 1n,
  });
}

export function nativeEvidence(
  commit: NativeCommitEvidence,
  artifacts: InputInteractionArtifactSnapshot,
): NativeInteractionEvidence {
  const targets = Object.freeze(artifacts.targets.map((entry) => target(commit, entry.nodeId)));
  const hitRegions: readonly NativeInteractionHitRegion[] = Object.freeze(
    artifacts.hitRegions.map((region) => {
      const nativeTarget = target(commit, region.targetId);
      const nativeOwner = target(commit, region.ownerId);
      return Object.freeze({
        target: nativeTarget,
        owner: nativeOwner,
        rect: Object.freeze({ ...region.rect }),
        ...(region.clipRect === undefined ? {} : { clipRect: region.clipRect }),
        ...(region.ownerSpan === undefined ? {} : { ownerSpan: region.ownerSpan }),
        ...(region.scrollOffset === undefined ? {} : { scrollOffset: region.scrollOffset }),
        layer: region.layer,
        paintOrder: region.paintOrder,
        visible: region.visible,
      });
    }),
  );
  const focusCandidates: NativeInteractionFocusCandidate[] = [];
  for (const scope of artifacts.focusScopes) {
    for (const [key, targetNode] of Object.entries(scope.directional ?? {})) {
      const separator = key.lastIndexOf(":");
      if (separator <= 0) continue;
      const sourceNode = BigInt(key.slice(0, separator));
      const direction = key.slice(separator + 1);
      if (
        direction !== "up" &&
        direction !== "down" &&
        direction !== "left" &&
        direction !== "right"
      )
        continue;
      focusCandidates.push(
        Object.freeze({
          source: target(commit, sourceNode),
          direction,
          target: target(commit, targetNode),
        }),
      );
    }
  }
  return Object.freeze({
    sessionGeneration: commit.sessionGeneration,
    sceneRevision: commit.sceneRevision,
    targets,
    commit,
    hitRegions,
    focusCandidates: Object.freeze(focusCandidates),
  });
}
