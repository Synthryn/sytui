import {
  DEFAULT_UNICODE_PROFILE,
  type MotionAuthoringNativeAdapter,
  type StyleEnvironment,
  type UnicodeProfileId,
} from "@sytui/core";
import type {
  InputInteractionArtifactSnapshot,
  NativeCapabilitySnapshot,
  NativeCommitContext,
  NativeOutputProfile,
  NativeTerminalModes,
  NativeTextSelection,
  NativeTargetBinding,
} from "@sytui/host-node";
import type { NativeRootCommit } from "./native-root.ts";
import type { UIViewport } from "./public-types.ts";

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
