import { DEFAULT_UNICODE_PROFILE, type UnicodeProfileId } from "./core/unicode-profile.ts";
import { type MotionAuthoringNativeAdapter } from "./core/motion-authoring.ts";
import { type StyleEnvironment } from "./core/style-types.ts";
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
  NativeScrollInput,
  NativeStyleStateEvidence,
} from "./host/index.ts";
import type { NativeRootCommit } from "./native-root.ts";
import type { UIViewport } from "./public-types.ts";
import type { SytuiMeasuredScroll, SytuiMeasuredScrollLookup } from "./public-types-source.ts";

interface NativeFacadeMeasuredScrollIndex {
  readonly commit: NativeAppliedCommit;
  /** Built on the first lookup: most commits are never asked, and the index covers every placement. */
  readonly targets: () => ReadonlyMap<string, SytuiMeasuredScroll>;
}

export interface NativeFacadeMeasuredScrollContext {
  readonly artifacts: InputInteractionArtifactSnapshot | null;
  readonly forViewport: (viewport: UIViewport | null | undefined) => SytuiMeasuredScrollLookup;
  readonly recordArtifacts: (artifacts: InputInteractionArtifactSnapshot | null) => void;
  readonly acceptedCommitCallbacks: Readonly<{
    readonly onAcceptedAppliedCommit: (commit: NativeAppliedCommit | null) => void;
    readonly onAcceptedMotionCommit: (commit: NativeAppliedCommit) => void;
  }>;
}

function nativeFacadeMeasuredScrollIndex(
  commit: NativeAppliedCommit | null,
): NativeFacadeMeasuredScrollIndex | null {
  const geometry = commit?.geometry;
  if (
    commit === null ||
    geometry === undefined ||
    !Number.isSafeInteger(commit.columns) ||
    commit.columns <= 0 ||
    !Number.isSafeInteger(commit.rows) ||
    commit.rows <= 0 ||
    geometry.witness.transaction !== commit.transaction ||
    geometry.witness.sessionGeneration !== commit.sessionGeneration ||
    geometry.witness.sceneRevision !== commit.sceneRevision ||
    geometry.witness.rootEpoch !== commit.rootEpoch ||
    geometry.witness.columns !== commit.columns ||
    geometry.witness.rows !== commit.rows
  ) {
    return null;
  }

  let targets: Map<string, SytuiMeasuredScroll> | undefined;
  const build = (): ReadonlyMap<string, SytuiMeasuredScroll> => {
    if (targets !== undefined) return targets;
    const built = new Map<string, SytuiMeasuredScroll>();
    const duplicateNodes = new Set<string>();
    for (const placement of geometry.placements) {
      if (duplicateNodes.has(placement.node)) continue;
      if (built.has(placement.node)) {
        built.delete(placement.node);
        duplicateNodes.add(placement.node);
        continue;
      }
      const target: NativeGeometryTarget = Object.freeze({
        node: placement.node,
        generation: placement.generation,
        nativeNode: placement.nativeNode,
      });
      built.set(placement.node, Object.freeze({ commit, target }));
    }
    targets = built;
    return built;
  };
  return Object.freeze({ commit, targets: build });
}

/**
 * Resolve one public node id against the accepted commit, its artifacts and the
 * viewport of the render asking. Any mismatch (another session, scene revision
 * or viewport size) yields `null`, never geometry for a different scene.
 */
function nativeFacadeMeasuredScrollFor(
  index: NativeFacadeMeasuredScrollIndex | null,
  artifacts: InputInteractionArtifactSnapshot | null,
  publicTargetIds: () => ReadonlySet<string>,
  viewport: UIViewport,
  publicNodeId: string,
): SytuiMeasuredScroll | null {
  if (
    index === null ||
    artifacts === null ||
    artifacts.sessionGeneration !== index.commit.sessionGeneration ||
    artifacts.sceneRevision !== index.commit.sceneRevision ||
    viewport.columns !== index.commit.columns ||
    viewport.rows !== index.commit.rows ||
    !publicTargetIds().has(publicNodeId)
  ) {
    return null;
  }
  return index.targets().get(publicNodeId) ?? null;
}

const noTargetIds = (): ReadonlySet<string> => new Set();

export function createNativeMeasuredScrollContext(): NativeFacadeMeasuredScrollContext {
  let artifacts: InputInteractionArtifactSnapshot | null = null;
  let publicTargetIds = noTargetIds;
  let index: NativeFacadeMeasuredScrollIndex | null = null;
  let motionFence: Readonly<{
    readonly sessionGeneration: string;
    readonly transaction: string;
  }> | null = null;
  const acceptedCommitCallbacks = Object.freeze({
    onAcceptedAppliedCommit: (commit: NativeAppliedCommit | null) => {
      if (commit === null) {
        index = null;
        return;
      }
      const nextIndex = nativeFacadeMeasuredScrollIndex(commit);
      if (nextIndex === null) {
        index = null;
        return;
      }
      if (motionFence !== null) {
        const newerSession = nextIndex.commit.sessionGeneration !== motionFence.sessionGeneration;
        if (
          !newerSession &&
          compareNativeTransactions(nextIndex.commit.transaction, motionFence.transaction) !== 1
        ) {
          index = null;
          return;
        }
        motionFence = null;
      }
      index = nextIndex;
    },
    onAcceptedMotionCommit: (commit: NativeAppliedCommit) => {
      if (index !== null && index.commit.sessionGeneration === commit.sessionGeneration) {
        const order = compareNativeTransactions(commit.transaction, index.commit.transaction);
        if (order !== null && order <= 0) return;
      }
      if (motionFence !== null && motionFence.sessionGeneration === commit.sessionGeneration) {
        const order = compareNativeTransactions(commit.transaction, motionFence.transaction);
        if (order !== null && order <= 0) return;
      }
      motionFence = Object.freeze({
        sessionGeneration: commit.sessionGeneration,
        transaction: commit.transaction,
      });
      index = null;
    },
  });
  return Object.freeze({
    get artifacts(): InputInteractionArtifactSnapshot | null {
      return artifacts;
    },
    // Resolved when called, so a lookup kept past its frame (an eager render
    // between frames) reads the latest accepted commit instead of going stale.
    forViewport: (viewport: UIViewport | null | undefined) => {
      if (viewport === null || viewport === undefined) return (): null => null;
      return (publicNodeId: string) =>
        nativeFacadeMeasuredScrollFor(index, artifacts, publicTargetIds, viewport, publicNodeId);
    },
    recordArtifacts: (nextArtifacts: InputInteractionArtifactSnapshot | null) => {
      if (nextArtifacts === null) return;
      artifacts = nextArtifacts;
      let ids: ReadonlySet<string> | undefined;
      publicTargetIds = () =>
        (ids ??= new Set(nextArtifacts.targets.map((target) => target.nodeId.toString(10))));
    },
    acceptedCommitCallbacks,
  });
}

function compareNativeTransactions(left: string, right: string): -1 | 0 | 1 | null {
  try {
    const leftValue = BigInt(left);
    const rightValue = BigInt(right);
    return leftValue === rightValue ? 0 : leftValue > rightValue ? 1 : -1;
  } catch {
    // A non-numeric transaction id has no ordering.
    return null;
  }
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

export interface NativeCommitContextInput {
  readonly artifacts: InputInteractionArtifactSnapshot | null | undefined;
  readonly preparedRoot: NativeRootCommit | null;
  readonly rootEpoch: bigint;
  readonly viewport: UIViewport;
  readonly targetBindings: readonly NativeTargetBinding[] | undefined;
  readonly styleEnvironment: StyleEnvironment;
  readonly profile: NativeOutputProfile | undefined;
  readonly capabilitySnapshot: NativeCapabilitySnapshot | undefined;
  readonly modes: NativeTerminalModes | undefined;
  readonly selection?: NativeTextSelection | undefined;
  readonly unicodeProfile?: UnicodeProfileId | undefined;
  readonly revealFocus?: boolean;
  readonly styleStates?: readonly NativeStyleStateEvidence[] | undefined;
  readonly scroll?: NativeScrollInput | undefined;
}

export function nativeCommitContext({
  artifacts,
  preparedRoot,
  rootEpoch,
  viewport,
  targetBindings,
  styleEnvironment,
  profile,
  capabilitySnapshot,
  modes,
  selection,
  unicodeProfile,
  revealFocus = false,
  styleStates,
  scroll,
}: NativeCommitContextInput): NativeCommitContext {
  const fallbackRootEpoch = String(preparedRoot?.epoch ?? rootEpoch);
  const focusStates =
    styleStates ??
    (targetBindings === undefined
      ? Object.freeze([])
      : Object.freeze(
          targetBindings.map((target) => ({
            node: target.nativeNode,
            generation: target.generation,
            focus: target.publicNode === artifacts?.accessibility.focusedNodeId,
          })),
        ));
  return Object.freeze({
    // Output needs the negotiated profile even without interaction artifacts; this fallback witness
    // is diagnostic only, as no interaction evidence is published without them.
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
    ...(styleEnvironment.contrast === "more" || styleEnvironment.contrast === "less"
      ? { contrast: styleEnvironment.contrast }
      : {}),
    ...(styleEnvironment.colorScheme === undefined
      ? {}
      : { dark: styleEnvironment.colorScheme === "dark" }),
    ...(styleEnvironment.mouse === undefined ? {} : { hoverCapable: styleEnvironment.mouse }),
    ...(modes === undefined ? {} : { modes }),
    ...(revealFocus ? { revealFocus } : {}),
    ...(scroll === undefined ? {} : { scroll }),
  });
}
