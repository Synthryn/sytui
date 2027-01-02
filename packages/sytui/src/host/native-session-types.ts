import type { NativeChildPtyConstructor } from "./native-child-process.ts";
import type { ChildProcessProvider, MarkupProvider, TextWrapProvider } from "../jsx/index.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";
import type { NativeMessages } from "./native-messages.ts";
import type { NativeArtifactIdentity } from "./native-artifact-identity.ts";
import type { NativeStyleRegistryHandle } from "./native-style-registry-private.ts";
import type { NativeMotionAuthoringHandle } from "./native-motion-private.ts";

export type NativeSessionOwnership = "app" | "caller";

export interface NativeSessionOptions {
  readonly headless?: boolean;
  readonly standaloneEscapeTimeoutMs?: number;
  /** `auto`, `cell` or `kitty`: the renderer the user chose; the native session never reads the environment for it. */
  readonly renderer?: string;
  /** `<level>[,file=<path>]`: the diagnostic log setting; the native session never reads the environment for it. */
  readonly log?: string;
  /** Footer rows when the session owns a split-footer terminal on the main screen. */
  readonly splitFooterRows?: number;
  /** Start the footer under the cursor instead of at the foot of the screen. */
  readonly splitFooterAnchorCursor?: boolean;
  /** Erase the footer on exit instead of leaving it on screen. */
  readonly splitFooterClearOnExit?: boolean;
  /** The application rewrites its rows after a resize. */
  readonly splitFooterRebuild?: boolean;
  /** Draw all text with the terminal's font, also over Kitty graphics surfaces. */
  readonly terminalText?: boolean;
  /** Solve layout in fractions of a device pixel where pixels draw the text, not in cells. */
  readonly pixelLayout?: boolean;
  /** Lay a headless session's frames out for pictures that are never drawn. For tests. */
  readonly previewPictureLayout?: boolean;
}

interface NativeInputParserOptions {
  readonly routeGeneration?: string;
  readonly maxInputBytes?: number;
  readonly maxEventsPerFeed?: number;
  readonly maxTextBytes?: number;
  readonly sequenceTimeoutMs?: number;
  readonly standaloneEscapeTimeoutMs?: number;
}

/** The caller-fed parser class exported by the loaded artifact; results are raw native records. */
export interface NativeInputParserHandle {
  readonly maxInputBytes: number;
  readonly sequenceTimeoutMs: number;
  pendingDeadlineAtMs(): number | null | undefined;
  feed(
    bytes: Uint8Array,
    atMs: number,
    routeGeneration?: string,
  ): {
    readonly events: unknown;
    readonly accepted: number;
    readonly remainder: Uint8Array;
  };
  advance(atMs: number): unknown;
  eof(atMs: number): unknown;
  resize(columns: number, rows: number, atMs: number): unknown;
  signal(signal: string, atMs: number): unknown;
  composition(phase: string, preedit: string, cursor: number, atMs: number): unknown;
  beginRoute(routeGeneration: string, atMs: number): unknown;
  reset(): void;
}

export interface NativeSealedExecutable {
  readonly fd: number;
  readonly size: number;
  readonly sha256: string;
  readonly seals: number;
}

export interface NativeSessionConstructor {
  new (): unknown;
}

export interface NativeBindingCandidate extends Readonly<Record<string, unknown>> {
  readonly NativeSession: NativeSessionConstructor;
  readonly create: (...args: readonly unknown[]) => unknown;
  readonly createSealedExecutable?: (...args: readonly unknown[]) => unknown;
  readonly NativeInputParser?: new (options?: NativeInputParserOptions) => NativeInputParserHandle;
  readonly NativeStyleRegistry?: new () => unknown;
  readonly StyleRegistry?: new () => unknown;
  readonly NativeMotionAuthoring?: new () => unknown;
  readonly MotionAuthoring?: new () => unknown;
  readonly wrapWindow?: (...args: readonly unknown[]) => unknown;
  readonly wrapRowCount?: (...args: readonly unknown[]) => unknown;
  readonly holdStderr?: (...args: readonly unknown[]) => unknown;
  readonly releaseStderr?: (...args: readonly unknown[]) => unknown;
  readonly noteProgress?: (...args: readonly unknown[]) => unknown;
  readonly sessionChanges?: (...args: readonly unknown[]) => unknown;
  readonly restoreConsole?: () => void;
  readonly reclaimConsole?: () => unknown;
  readonly setConsoleRaw?: (...args: readonly unknown[]) => unknown;
  readonly takeUnreadInput?: () => unknown;
  readonly markdownParse?: (...args: readonly unknown[]) => unknown;
  readonly highlightCode?: (...args: readonly unknown[]) => unknown;
  readonly diffText?: (...args: readonly unknown[]) => unknown;
  readonly imageError?: (...args: readonly unknown[]) => unknown;
  readonly validatePrograms?: (...args: readonly unknown[]) => unknown;
  readonly NativeChildPty?: NativeChildPtyConstructor;
  readonly nativeMessages?: (...args: readonly unknown[]) => unknown;
}

export interface NativeSessionValue extends Readonly<Record<string, unknown>> {
  readonly dispose: (...args: readonly unknown[]) => unknown;
  readonly isDisposed: (...args: readonly unknown[]) => unknown;
  readonly commit: (...args: readonly unknown[]) => unknown;
  readonly startMotion?: (...args: readonly unknown[]) => unknown;
  readonly pollMotion?: (...args: readonly unknown[]) => unknown;
  readonly nextMotionWake?: (...args: readonly unknown[]) => unknown;
  readonly motionWakeDelayMicros?: (...args: readonly unknown[]) => unknown;
  readonly motionWakeHeld?: (...args: readonly unknown[]) => unknown;
  readonly pendingMotion?: (...args: readonly unknown[]) => unknown;
  readonly commitMotionFrame?: (...args: readonly unknown[]) => unknown;
  readonly cancelMotion?: (...args: readonly unknown[]) => unknown;
  readonly testAdvanceMotionClock?: (...args: readonly unknown[]) => unknown;
  readonly commitWithContext?: (...args: readonly unknown[]) => unknown;
  readonly renderCustomSurface?: (...args: readonly unknown[]) => unknown;
  readonly drainEvents: (...args: readonly unknown[]) => unknown;
  readonly pendingEvents: (...args: readonly unknown[]) => unknown;
  readonly failedCommitTransaction?: (...args: readonly unknown[]) => unknown;
  readonly failedCommitRequiresRecovery?: (...args: readonly unknown[]) => unknown;
  readonly outputRecoveryTransaction?: (...args: readonly unknown[]) => unknown;
  readonly pendingReadyEvents?: (...args: readonly unknown[]) => unknown;
  readonly deferPresentation?: (...args: readonly unknown[]) => unknown;
  readonly presentCommit?: (...args: readonly unknown[]) => unknown;
  readonly waitForCommit?: (...args: readonly unknown[]) => unknown;
  readonly feedInput: (...args: readonly unknown[]) => unknown;
  readonly feedInputWithAdmission?: (...args: readonly unknown[]) => unknown;
  readonly pendingInputDeadline?: (...args: readonly unknown[]) => unknown;
  readonly advanceInput?: (...args: readonly unknown[]) => unknown;
  readonly eof?: (...args: readonly unknown[]) => unknown;
  readonly signal?: (...args: readonly unknown[]) => unknown;
  readonly composition?: (...args: readonly unknown[]) => unknown;
  readonly drainInputEvents: (...args: readonly unknown[]) => unknown;
  readonly drainInputEventsWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly pendingInputEvents: (...args: readonly unknown[]) => unknown;
  readonly pendingReadyInputEvents?: (...args: readonly unknown[]) => unknown;
  readonly workerHasWork?: (...args: readonly unknown[]) => unknown;
  readonly outputStopped?: (...args: readonly unknown[]) => unknown;
  readonly resize: (...args: readonly unknown[]) => unknown;
  readonly drainOutput: (...args: readonly unknown[]) => unknown;
  readonly pendingOutput: (...args: readonly unknown[]) => unknown;
  readonly lastFrameRevision: (...args: readonly unknown[]) => unknown;
  readonly lastAppliedCommit?: (...args: readonly unknown[]) => unknown;
  readonly terminalObservation?: (...args: readonly unknown[]) => unknown;
  readonly bindHostRouteWitness?: (...args: readonly unknown[]) => unknown;
  readonly nativeVectorGraphicsEvidence?: (...args: readonly unknown[]) => unknown;
  readonly hitTest?: (...args: readonly unknown[]) => unknown;
  readonly inputCaretAt?: (...args: readonly unknown[]) => unknown;
  readonly paintDetached?: (...args: readonly unknown[]) => unknown;
  readonly readComputedStyle?: (...args: readonly unknown[]) => unknown;
  readonly selectStyleInspection?: (...args: readonly unknown[]) => unknown;
  readonly readStyleInspection?: (...args: readonly unknown[]) => unknown;
  readonly enableFrameInspection?: (...args: readonly unknown[]) => unknown;
  readonly readFrameInspection?: (...args: readonly unknown[]) => unknown;
  readonly setMouseModeLease?: (...args: readonly unknown[]) => unknown;
  readonly writeTerminalSequence?: (...args: readonly unknown[]) => unknown;
  readonly setFooterRows?: (...args: readonly unknown[]) => unknown;
  readonly writeAbove?: (...args: readonly unknown[]) => unknown;
  readonly wroteAbove?: (...args: readonly unknown[]) => unknown;
  readonly endFooterAnswers?: (...args: readonly unknown[]) => unknown;
  readonly rewriteAbove?: (...args: readonly unknown[]) => unknown;
  readonly clearScrollback?: (...args: readonly unknown[]) => unknown;
  readonly suspendTerminal?: (...args: readonly unknown[]) => unknown;
  readonly resumeTerminal?: (...args: readonly unknown[]) => unknown;
  readonly replayTerminalModes?: (...args: readonly unknown[]) => unknown;
  readonly mouseModeRestoreStatus?: (...args: readonly unknown[]) => unknown;
  readonly enableCompletionReceipts?: (...args: readonly unknown[]) => unknown;
  readonly completionReceipt?: (...args: readonly unknown[]) => unknown;
  readonly lastFrameWarnings?: (...args: readonly unknown[]) => unknown;
  readonly snapshot?: (...args: readonly unknown[]) => unknown;
  readonly peekOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly drainOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly setWakeHandler: (...args: readonly unknown[]) => unknown;
  readonly wakeCount: (...args: readonly unknown[]) => unknown;
}

/** Descriptor 2 held in the native layer; `release` hands back what was written meanwhile. */
export interface HeldStderr {
  /** Without `draws` it only watches for the process being killed. */
  hold(restore: string, draws: boolean): boolean;
  /**
   * With `unrestored` true, the restore bytes are written once the terminal takes bytes again. With
   * `null` the terminal is lent, and nothing is written to it later.
   */
  release(unrestored: boolean | null): string | null;
  /** What takes the shown progress away should the process be killed; empty for none shown. */
  noteProgress(remove: string): void;
  /** What undoes the changes the session has made and not put back. */
  changes(): string;
}

/** What `validatePrograms` found wrong with one declaration of a class. */
interface NativeClassFinding {
  readonly candidate: string;
  readonly code: string;
  readonly reason: string;
}

export interface NativeBinding {
  readonly artifactIdentity?: NativeArtifactIdentity;
  readonly NativeSession: new () => NativeSessionHandle;
  readonly create: (options?: NativeSessionOptions) => NativeSessionHandle;
  readonly createSealedExecutable?: (bytes: Uint8Array) => NativeSealedExecutable;
  readonly NativeInputParser?: new (options?: NativeInputParserOptions) => NativeInputParserHandle;
  readonly NativeStyleRegistry?: new () => NativeStyleRegistryHandle;
  readonly NativeMotionAuthoring?: new () => NativeMotionAuthoringHandle;
  /** Rust-canonical text wrapping, absent when the artifact predates it. */
  readonly textWrap?: TextWrapProvider;
  /** Keeps descriptor 2 away from the terminal an app owns; absent from older artifacts. */
  readonly heldStderr?: HeldStderr;
  readonly restoreConsole?: () => void;
  /** Turns raw mode on again after a shell turned it off, and tells whether it had to. */
  readonly reclaimConsole?: () => boolean;
  /** Raw mode of input no session draws for; `false` leaves it to the caller. */
  readonly setConsoleRaw?: (raw: boolean) => boolean;
  /** Returns once the input that came while the terminal was last given back. */
  readonly takeUnreadInput?: () => Uint8Array;
  /** Rust-canonical Markdown parsing and highlighting, absent when the artifact predates them. */
  readonly markup?: MarkupProvider;
  /** The declaration checks of program packets without a session, absent when the artifact predates them. */
  readonly validatePrograms?: (packets: readonly Uint8Array[]) => readonly NativeClassFinding[];
  /** Child processes on their own PTY, absent when the artifact predates them or has no PTYs. */
  readonly childProcess?: ChildProcessProvider;
  /** Messages the Rust core owns and the host classifies native errors by. */
  readonly messages: NativeMessages;
}

export type NativeOptionalSessionMethods = Pick<
  NativeSessionHandle,
  | "failedCommitTransaction"
  | "failedCommitRequiresRecovery"
  | "outputRecoveryTransaction"
  | "pendingReadyEvents"
  | "waitForCommit"
  | "deferPresentation"
  | "presentCommit"
  | "pendingReadyInputEvents"
  | "commitWithContext"
  | "drainInputEventsWithProvenance"
  | "feedInputWithAdmission"
  | "pendingInputDeadline"
  | "advanceInput"
  | "eof"
  | "signal"
  | "composition"
  | "lastAppliedCommit"
  | "terminalObservation"
  | "bindHostRouteWitness"
  | "nativeVectorGraphicsEvidence"
  | "setMouseModeLease"
  | "writeTerminalSequence"
  | "setFooterRows"
  | "writeAbove"
  | "wroteAbove"
  | "endFooterAnswers"
  | "rewriteAbove"
  | "clearScrollback"
  | "suspendTerminal"
  | "resumeTerminal"
  | "replayTerminalModes"
  | "mouseModeRestoreStatus"
  | "lastFrameWarnings"
  | "enableCompletionReceipts"
  | "completionReceipt"
  | "hitTest"
  | "inputCaretAt"
  | "paintDetached"
  | "selectStyleInspection"
  | "readStyleInspection"
  | "enableFrameInspection"
  | "readFrameInspection"
  | "snapshot"
  | "startMotion"
  | "pollMotion"
  | "nextMotionWake"
  | "motionWakeDelayMicros"
  | "motionWakeHeld"
  | "pendingMotion"
  | "commitMotionFrame"
  | "cancelMotion"
  | "testAdvanceMotionClock"
  | "peekOutputWithProvenance"
  | "drainOutputWithProvenance"
>;
