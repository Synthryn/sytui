import type {
  NativeCapabilitySnapshot,
  NativeColorDepth,
  NativeOutputProfile,
  NativeTextSelection,
  NativeOverlay,
  NativeTargetBinding,
  NativeTerminalModes,
} from "./native-public-types.ts";
import type { UnicodeProfileId } from "../core/index.ts";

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
  /** `aria-*` attributes (`aria-selected:`, `aria-[sort=ascending]:`); the key is the name without the prefix. */
  readonly aria?: readonly NativeStyleDataState[];
  /** Group markers this node carries (`group`, `group/name`); "" is the bare marker. */
  readonly groups?: readonly string[];
  /** Peer markers this node carries (`peer`, `peer/name`); "" is the bare marker. */
  readonly peers?: readonly string[];
  /** Container marker (`@container`, `@container/name`) the node establishes; "" names the unnamed one. */
  readonly container?: Readonly<{ name: string }> | null;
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
  /** Feeds `dark:`; unknown evidence leaves the variant inactive. */
  readonly dark?: boolean;
  /** Feeds `hover:` (`@media (hover: hover)`); unknown evidence leaves it inactive. */
  readonly hoverCapable?: boolean;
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
