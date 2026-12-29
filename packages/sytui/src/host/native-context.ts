import type {
  NativeCapabilitySnapshot,
  NativeColorDepth,
  NativeOutputProfile,
  NativeTextSelection,
  NativeOverlay,
  NativeTargetBinding,
  NativeTerminalModes,
} from "./native-public-types.ts";
import type { UnicodeProfileId } from "../core/unicode-profile.ts";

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
  /** The node's own `dir` attribute (`ltr:` / `rtl:` resolve the nearest one). */
  readonly dir?: "ltr" | "rtl";
}

export interface NativeStyleDataState {
  readonly key: string;
  readonly value: string;
}

/** The tunable constants of scroll feel; absent fields keep the engine's own. */
export interface NativeScrollFeel {
  /** Rows of a lone wheel notch; 1 turns acceleration off. */
  readonly notchRows?: number;
  /** Whether page, end, scrollbar and focus jumps glide. */
  readonly animate?: boolean;
}

/** One gesture, in the order it happened. */
export interface NativeScrollCommand {
  readonly kind: "wheel" | "line" | "page" | "home" | "end" | "to";
  /** Native node under the pointer or holding focus; `to` names the container itself. */
  readonly node: string;
  /** Rows of a `wheel` or `line`, pages of a `page`, the row of a `to`; columns on `axis: "x"`. */
  readonly amount?: number;
  /** Moves along columns; `home` and `end` then go to the first and last column. Absent: rows. */
  readonly axis?: "x";
  /** Whether a `to` glides. */
  readonly smooth?: boolean;
  /** Milliseconds on the host's monotonic clock when the gesture was seen. */
  readonly atMillis: number;
  /** Native node whose subtree the gesture may not leave, such as an open modal. */
  readonly scope?: string;
}

export interface NativeScrollInput {
  readonly feel?: NativeScrollFeel;
  readonly commands: readonly NativeScrollCommand[];
}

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
  /** Feeds `prefers-contrast`; absent is no preference. */
  readonly contrast?: "more" | "less";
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
  /**
   * Gestures to scroll by and the feel to scroll with. Rust picks the container and the rows,
   * glides them on its motion clock and reveals focus the same way; the host only forwards.
   */
  readonly scroll?: NativeScrollInput;
}
