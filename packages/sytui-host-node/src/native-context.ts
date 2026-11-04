import type {
  NativeCapabilitySnapshot,
  NativeColorDepth,
  NativeOutputProfile,
  NativeTextSelection,
  NativeOverlay,
  NativeTargetBinding,
  NativeTerminalModes,
} from "./native-public-types.ts";
import type { UnicodeProfileId } from "@sytui/core";

/** Generation-scoped interaction evidence for one retained native node. */
export interface NativeStyleStateEvidence {
  readonly node: string;
  readonly generation: string;
  readonly hover?: boolean;
  readonly focus?: boolean;
  readonly focusVisible?: boolean;
  readonly focusWithin?: boolean;
  readonly active?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly checked?: boolean;
  readonly expanded?: boolean;
  readonly dataStates?: readonly NativeStyleDataState[];
}

export interface NativeStyleDataState {
  readonly key: string;
  readonly value: string;
}

/** Derive generation-scoped native focus evidence from the committed target. */
/** Public scene metadata carried with an admitted native mutation. */
export interface NativeCommitContext {
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
  readonly frame?: string;
  readonly targetBindings?: readonly NativeTargetBinding[];
  readonly overlays?: readonly NativeOverlay[];
  readonly colorDepth?: NativeColorDepth;
  readonly noColor?: boolean;
  readonly profile?: NativeOutputProfile;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly capabilitySnapshot?: NativeCapabilitySnapshot;
  readonly styleStates?: readonly NativeStyleStateEvidence[];
  readonly selection?: NativeTextSelection;
  readonly reducedMotion?: boolean;
  readonly modes?: NativeTerminalModes;
  readonly fullFrame?: boolean;
  readonly recoveryOfTransaction?: string;
  /**
   * Scroll the node holding focus evidence in this commit into view through
   * its scroll owners, the way a browser does when a focus request lands on an
   * offscreen element. Layout and the owner offsets stay Rust-owned.
   */
  readonly revealFocus?: boolean;
}
