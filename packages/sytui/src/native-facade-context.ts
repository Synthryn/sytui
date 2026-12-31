import { DEFAULT_UNICODE_PROFILE, type UnicodeProfileId } from "./core/unicode-profile.ts";
import { type MotionAuthoringNativeAdapter } from "./core/motion-authoring.ts";
import { type StyleEnvironment } from "./core/style-types.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeCapabilitySnapshot,
  NativeCommitContext,
  NativeOutputProfile,
  NativeTerminalModes,
  NativeTextSelection,
  NativeTargetBinding,
  NativeScrollInput,
  NativeStyleStateEvidence,
} from "./host/index.ts";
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
