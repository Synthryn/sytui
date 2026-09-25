import {
  DEFAULT_UNICODE_PROFILE,
  type MotionAuthoringNativeAdapter,
  type StyleEnvironment,
  type UnicodeProfileId,
} from "@sytui/core";
import type {
  InputInteractionArtifactSnapshot,
  NativeAppliedCommit,
  NativeCapabilitySnapshot,
  NativeCommitContext,
  NativeGeometryTarget,
  NativeOutputProfile,
  NativeTerminalModes,
  NativeTextSelection,
  NativeTargetBinding,
} from "@sytui/host-node";
import type { NativeRootCommit } from "./native-root.ts";
import type { UIViewport } from "./public-types.ts";
import type { SytuiMeasuredScroll, SytuiMeasuredScrollLookup } from "./public-types-source.ts";

export interface NativeFacadeMeasuredScrollIndex {
  readonly commit: NativeAppliedCommit;
  readonly targets: ReadonlyMap<string, SytuiMeasuredScroll>;
}

export interface NativeFacadeMeasuredScrollContext {
  readonly artifacts: InputInteractionArtifactSnapshot | null;
  readonly forViewport: (viewport: UIViewport | null | undefined) => SytuiMeasuredScrollLookup;
  readonly recordArtifacts: (artifacts: InputInteractionArtifactSnapshot | null) => void;
  readonly acceptAppliedCommit: (commit: NativeAppliedCommit | null) => void;
}

export function nativeFacadeMeasuredScrollIndex(
  commit: NativeAppliedCommit | null,
): NativeFacadeMeasuredScrollIndex | null {
  const geometry = commit?.geometry;
  const witness = geometry?.witness;
  if (
    commit === null ||
    geometry === undefined ||
    witness === undefined ||
    !Number.isSafeInteger(commit.columns) ||
    commit.columns <= 0 ||
    !Number.isSafeInteger(commit.rows) ||
    commit.rows <= 0 ||
    witness.transaction !== commit.transaction ||
    witness.sessionGeneration !== commit.sessionGeneration ||
    witness.sceneRevision !== commit.sceneRevision ||
    witness.rootEpoch !== commit.rootEpoch ||
    witness.columns !== commit.columns ||
    witness.rows !== commit.rows
  ) {
    return null;
  }

  const targets = new Map<string, SytuiMeasuredScroll>();
  const duplicateNodes = new Set<string>();
  for (const placement of geometry.placements) {
    if (duplicateNodes.has(placement.node)) continue;
    if (targets.has(placement.node)) {
      targets.delete(placement.node);
      duplicateNodes.add(placement.node);
      continue;
    }
    const target: NativeGeometryTarget = Object.freeze({
      node: placement.node,
      generation: placement.generation,
      nativeNode: placement.nativeNode,
    });
    targets.set(placement.node, Object.freeze({ commit, target }));
  }
  return Object.freeze({ commit, targets });
}

export function nativeFacadeMeasuredScrollFor(
  index: NativeFacadeMeasuredScrollIndex | null,
  artifacts: InputInteractionArtifactSnapshot | null,
  publicTargetIds: ReadonlySet<string>,
  viewport: UIViewport | null | undefined,
  isCurrent: () => boolean,
): SytuiMeasuredScrollLookup {
  if (
    index === null ||
    artifacts === null ||
    viewport === null ||
    viewport === undefined ||
    artifacts.sessionGeneration !== index.commit.sessionGeneration ||
    artifacts.sceneRevision !== index.commit.sceneRevision ||
    viewport.columns !== index.commit.columns ||
    viewport.rows !== index.commit.rows
  ) {
    return () => null;
  }
  return (publicNodeId) => {
    if (!isCurrent() || !publicTargetIds.has(publicNodeId)) return null;
    return index.targets.get(publicNodeId) ?? null;
  };
}

export function createNativeMeasuredScrollContext(): NativeFacadeMeasuredScrollContext {
  let artifacts: InputInteractionArtifactSnapshot | null = null;
  let publicTargetIds: ReadonlySet<string> = new Set();
  let index: NativeFacadeMeasuredScrollIndex | null = null;
  return Object.freeze({
    get artifacts(): InputInteractionArtifactSnapshot | null {
      return artifacts;
    },
    forViewport: (viewport: UIViewport | null | undefined) => {
      const acceptedIndex = index;
      const acceptedArtifacts = artifacts;
      const acceptedTargetIds = publicTargetIds;
      return nativeFacadeMeasuredScrollFor(
        acceptedIndex,
        acceptedArtifacts,
        acceptedTargetIds,
        viewport,
        () =>
          index === acceptedIndex &&
          artifacts === acceptedArtifacts &&
          publicTargetIds === acceptedTargetIds,
      );
    },
    recordArtifacts: (nextArtifacts: InputInteractionArtifactSnapshot | null) => {
      if (nextArtifacts === null) return;
      artifacts = nextArtifacts;
      publicTargetIds = new Set(nextArtifacts.targets.map((target) => target.nodeId.toString(10)));
    },
    acceptAppliedCommit: (commit: NativeAppliedCommit | null) => {
      index = nativeFacadeMeasuredScrollIndex(commit);
    },
  });
}

export interface NativeFacadeOutputContext {
  readonly profile?: NativeOutputProfile;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly capabilitySnapshot?: () => NativeCapabilitySnapshot;
  readonly modes?: NativeTerminalModes;
  readonly motionAuthoring?: MotionAuthoringNativeAdapter;
}

export interface NativeFacadeOutputContextSnapshot {
  readonly profile: NativeOutputProfile | undefined;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly capabilitySnapshot: (() => NativeCapabilitySnapshot) | undefined;
  readonly modes: NativeTerminalModes | undefined;
  readonly motionAuthoring: MotionAuthoringNativeAdapter | undefined;
}

export function nativeOutputContext(
  value: NativeFacadeOutputContext,
): NativeFacadeOutputContextSnapshot {
  return Object.freeze({
    profile: value.profile,
    unicodeProfile: value.unicodeProfile,
    capabilitySnapshot: value.capabilitySnapshot,
    modes: value.modes,
    motionAuthoring: value.motionAuthoring,
  });
}

export function nativeCommitContext(
  artifacts: InputInteractionArtifactSnapshot | null | undefined,
  preparedRoot: NativeRootCommit | null,
  rootEpoch: bigint,
  viewport: UIViewport,
  targetBindings: readonly NativeTargetBinding[] | undefined,
  styleEnvironment: StyleEnvironment,
  profile: NativeOutputProfile | undefined,
  capabilitySnapshot: NativeCapabilitySnapshot | undefined,
  modes: NativeTerminalModes | undefined,
  selection?: NativeTextSelection,
  unicodeProfile?: UnicodeProfileId,
): NativeCommitContext {
  const fallbackRootEpoch = String(preparedRoot?.epoch ?? rootEpoch);
  const focusStates =
    targetBindings === undefined
      ? Object.freeze([])
      : Object.freeze(
          targetBindings.map((target) => ({
            node: target.nativeNode,
            generation: target.generation,
            focus: target.publicNode === artifacts?.accessibility.focusedNodeId,
          })),
        );
  return Object.freeze({
    // Native output must receive the negotiated profile even when interaction
    // artifacts are unavailable. The fallback witness remains diagnostic-only
    // because no interaction evidence can be published without artifacts.
    sessionGeneration: artifacts?.sessionGeneration ?? "1",
    sceneRevision: artifacts?.sceneRevision ?? fallbackRootEpoch,
    rootEpoch: fallbackRootEpoch,
    columns: viewport.columns,
    rows: viewport.rows,
    ...(preparedRoot?.frameId === undefined ? {} : { frame: preparedRoot.frameId }),
    ...(targetBindings === undefined ? {} : { targetBindings }),
    ...(styleEnvironment.colorDepth === undefined
      ? {}
      : { colorDepth: styleEnvironment.colorDepth }),
    ...(styleEnvironment.noColor === undefined ? {} : { noColor: styleEnvironment.noColor }),
    ...(profile === undefined ? {} : { profile }),
    unicodeProfile: unicodeProfile ?? DEFAULT_UNICODE_PROFILE,
    ...(capabilitySnapshot === undefined ? {} : { capabilitySnapshot }),
    styleStates: focusStates,
    ...(selection === undefined ? {} : { selection }),
    ...(styleEnvironment.reducedMotion === undefined
      ? {}
      : { reducedMotion: styleEnvironment.reducedMotion }),
    ...(modes === undefined ? {} : { modes }),
  });
}
