import type { AccessibilitySnapshot } from "../spec/index.ts";
import type { NativeOverlayPlacement } from "../jsx/index.ts";

import type { InputCompositionPhase, InputEvent, InputSignal } from "./input-types.ts";
import type { NativeArtifactIdentity } from "./native-artifact-identity.ts";
import type { NativeSelectionOptions } from "./native-artifact.ts";
import type { NativeCommitContext } from "./native-context.ts";
import type { NativeFrameSnapshot } from "./native-frame.ts";
import type { NativeInteractionGeometry } from "./native-geometry-model.ts";
import type {
  NativeFrameInspectionQuery,
  NativeFrameInspectionRead,
} from "./native-frame-inspection-types.ts";
import type {
  NativeStyleInspectionQuery,
  NativeStyleInspectionRead,
} from "./native-style-inspection-types.ts";
import type {
  NativeMotionCommitAcknowledgement,
  NativeMotionFrame,
  NativeMotionStart,
  NativeMotionStartRequest,
} from "./native-motion-session.ts";

export interface NativeLoaderOptions extends NativeSelectionOptions {
  readonly artifactPath?: string | URL;
  /** Use a mode-free boundary when another host owns process stdio. */
  readonly headless?: boolean;
  /** Lone ESC ambiguity window in milliseconds; positive uint32, default 50. */
  readonly standaloneEscapeTimeoutMs?: number;
  /** `auto`, `cell` or `kitty`; overrides `SYTUI_RENDERER` for this session. */
  readonly renderer?: string;
  /** `<level>[,file=<path>]`; overrides `SYTUI_LOG` for this session. */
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
  /**
   * File where verified digests of the native package files are remembered between starts. A file
   * whose identity (device, inode, mode, size, mtime, ctime) is unchanged since it verified
   * against its attested digest is not hashed again; any other file is. The file is used only when
   * this user alone owns and can write it and its directory; it is created with mode 0600. On
   * Windows it must be inside `%LOCALAPPDATA%`, and only native files inside the user's profile
   * folder are remembered; the others are hashed on every start.
   */
  readonly trustCache?: string;
}

export interface NativeCommitAcknowledgement {
  readonly accepted: boolean;
  readonly transaction: string;
  readonly queued: number;
  readonly woke: boolean;
}

export type NativeColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";
/** Native terminal facts and the generations that identify the same sample. */
export interface NativeTerminalObservation {
  readonly route: string;
  readonly columns: number;
  readonly rows: number;
  readonly colorDepth: NativeColorDepth | null;
  readonly inputIsTerminal: boolean;
  readonly outputIsTerminal: boolean;
  readonly headless: boolean;
  readonly hostRoute: string | null;
  readonly hostRouteGeneration: string | null;
  readonly hostRouteEpoch: string | null;
  readonly nativeSessionGeneration: string;
  readonly nativeRouteGeneration: string;
  readonly resizeGeneration: string;
  /** Counts images the terminal freed that were uploaded again; a change asks the host to repaint. */
  readonly graphicsReuploadGeneration: string;
  /** Renderer the native session selected from its current terminal proof. */
  readonly renderBackend: NativeRenderBackend;
  /** Renderer the whole screen was last painted with; `null` while it was not, or is mixed. */
  readonly paintedBackend?: NativeRenderBackend | null;
  /** The `graphicsReuploadGeneration` of that paint. */
  readonly paintedReuploadGeneration?: string | null;
  /** The last frame left pictures as cells; frames that upload them are still to come. */
  readonly picturesPending?: boolean;
  /** Why pixels stopped being drawn; `null` while they are, and before they ever were. */
  readonly graphicsLossReason: string | null;
  /** `cells` once the terminal settled on cells: no proof of pixels is running or to be retried. */
  readonly graphicsProof: "holding" | "pending" | "open" | "cells";
  /** The terminal's answer to the version query, as `kitty(0.51.1)`. */
  readonly terminalVersion?: string | null;
  /** Whether the terminal answered the keyboard-protocol query. */
  readonly keyboardProtocol?: boolean;
  /** Parameters of the device-attributes replies (DA1, DA2). */
  readonly deviceAttributes?: string | null;
  readonly secondaryAttributes?: string | null;
  /** The Sixel geometry reply (XTSMGRAPHICS). */
  readonly graphicsAttributes?: string | null;
  /** From the background colour the terminal reported; `null` until it reports one. */
  readonly colorScheme?: "dark" | "light" | null;
}

/** `kitty` paints rich surfaces as graphics; `cell` lowers them to terminal cells. */
export type NativeRenderBackend = "kitty" | "cell";

/** Change the mouse lease; native admission captures the current input generation. */
export interface NativeMouseModeLeaseRequest {
  readonly operation: "acquire" | "release";
}

/** Native evidence that mouse reporting was restored; `Unknown` needs a caller-owned remedy. */
export type NativeMouseModeRestoreStatus = "ConfirmedRestored" | "Unknown";

export type NativeOutputProfileKind = "plain" | "ansi" | "terminfo";
export type NativeOutputProfile =
  | Readonly<{ readonly kind: "plain" }>
  | Readonly<{
      readonly kind: "ansi";
      readonly colorDepth?: NativeColorDepth;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
      readonly textSizing?: boolean;
    }>
  | Readonly<{
      readonly kind: "terminfo";
      readonly name: string;
      readonly colorDepth?: NativeColorDepth;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
      readonly textSizing?: boolean;
    }>;
export type NativeCapabilityState = "disabled" | "observed" | "unknown" | "unsupported";
export type NativeCapabilitySource =
  | "configuration"
  | "environment"
  | "probe"
  | "route-observation"
  | "user";
export type NativeCapabilityRecognition = "confirmed" | "unknown";

export interface NativeCapabilityEvidence {
  readonly feature: string;
  readonly state: NativeCapabilityState;
  readonly source: NativeCapabilitySource;
  readonly routeGeneration: string;
  readonly recognition: NativeCapabilityRecognition;
  readonly conflict: boolean;
}

export interface NativeCapabilitySnapshot {
  readonly route?: string;
  readonly routeGeneration: string;
  readonly evidence: readonly NativeCapabilityEvidence[];
}

export interface NativeTerminalModes {
  readonly alternateScreen: boolean;
  readonly bracketedPaste: boolean;
  readonly cursor: boolean;
  readonly mouse: boolean;
}

export interface NativeTextSelectionPoint {
  readonly column: number;
  readonly row: number;
}

/** Inclusive renderer-wide selection in composed cell coordinates. */
export interface NativeTextSelection {
  readonly left?: number;
  readonly right?: number;
  readonly anchor: NativeTextSelectionPoint;
  readonly extent: NativeTextSelectionPoint;
}

export interface NativeAnsiSpan {
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly start: number;
  readonly end: number;
}

export interface NativeCommitSubmission {
  readonly bytes: Uint8Array;
  readonly context?: NativeCommitContext;
}

export interface NativeTargetBinding {
  readonly publicNode: string;
  readonly nativeNode: string;
  readonly generation: string;
}

interface NativeOverlayBase {
  readonly id: string;
  readonly owner: string;
  readonly x: number;
  readonly y: number;
  readonly zIndex: number;
  readonly backdrop?: boolean;
}

export type NativeOverlay = NativeOverlayBase &
  (
    | Readonly<{
        readonly kind: "rectangle";
        readonly width: number;
        readonly height: number;
        readonly clipToOwner: boolean;
      }>
    | Readonly<{
        readonly kind: "retained";
        /** Native overlay root whose current geometry is projected at x/y. */
        readonly retainedRoot: string;
        /** On the entry whose owner is that root: a rule the engine solves in place of x/y, for all its entries. */
        readonly placement?: NativeOverlayPlacement;
      }>
  );

export interface NativeAppliedCommit {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
  /**
   * Rows the committed frame occupies. Below `rows` only when the root sets `fitHeight`: the
   * layout then treats `rows` as a cap and paints at content height. Internal; the inline
   * footer reads it to size itself.
   */
  readonly contentRows?: number;
  /** Whether the frame is already written: nothing could refuse it, so no `presentCommit` answers for it. */
  readonly presented?: boolean;
  /** Logical frame identity from the commit context, not a host chunk counter. */
  readonly frame?: string;
  readonly geometry?: NativeInteractionGeometry;
  /** Content-bound visual evidence captured by the native frame pipeline. */
  readonly nativeFrame?: NativeFrameSnapshot;
  /** Native display-text ranges, excluding terminal control bytes. */
  readonly ansiSpans?: readonly NativeAnsiSpan[];
  /** Microseconds until the next frame a transition or animation needs; absent when idle. */
  readonly motionWakeDelayMicros?: string;
  /** The nodes marked `data-exiting` whose transitions are over or never started. */
  readonly settledExits?: readonly string[];
  /** The containers this commit scrolled to show the focused element. */
  readonly revealed?: readonly string[];
}

export interface NativeSceneNodeSnapshot {
  readonly id: string;
  readonly kind: string;
  readonly children: readonly string[];
  readonly text?: string | null;
}

export interface NativeSceneSnapshot {
  readonly rootId: string | null;
  readonly nodes: readonly NativeSceneNodeSnapshot[];
}

export interface NativeStyleSnapshot {
  readonly classes: readonly string[];
}

export interface NativeFocusSnapshot {
  readonly focusedNodeId: string | null;
  readonly order: readonly string[];
  readonly scope: string;
}

export type NativeSemanticSnapshot = AccessibilitySnapshot;

export interface NativeInputObservation {
  readonly callbackToken: string | null;
  readonly commandId: string;
  readonly key: string;
  readonly modifiers: readonly string[];
  readonly outcome: string;
  readonly registration: string | null;
  readonly route: string;
  readonly sequence: string;
  readonly targetId: string | null;
  readonly targetGeneration: string | null;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly routeGeneration: string;
}

export interface NativeEventObservation {
  readonly callbackToken?: string;
  readonly kind: string;
  readonly key?: string;
  readonly modifiers?: readonly string[];
  readonly sequence: string;
  readonly targetId?: string;
  readonly actionId?: string;
  readonly commandId?: string;
  readonly inputRoute?: string;
  readonly outcome?: string;
  readonly registration?: string;
  readonly targetGeneration?: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly routeGeneration: string;
}

export interface NativeAuthoritySnapshot {
  readonly scene: NativeSceneSnapshot;
  readonly style: NativeStyleSnapshot;
  readonly focus: NativeFocusSnapshot;
  readonly semanticSnapshot: NativeSemanticSnapshot;
  readonly input: NativeInputObservation | null;
  readonly events: readonly NativeEventObservation[];
}

export interface NativeOutputChunk {
  readonly bytes: Uint8Array;
  readonly transaction: string;
  readonly frame: string;
  readonly rootEpoch: string;
  readonly offset: number;
  readonly total: number;
}

export interface NativeInputAdmission {
  readonly sequence: string;
  readonly admissionId?: string;
  readonly transaction: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

export interface NativeInputFeedAcknowledgement {
  /** Number of decoded native parser records admitted by this feed. */
  readonly count: number;
  readonly admissionId: string | null;
}

export interface NativeInputDeadlineMetadata {
  readonly pending: boolean;
  readonly generation: string;
  /** Rust parser timestamp identifying the current pending record's origin. */
  readonly origin: string;
  /** Rust-selected ambiguity window or incomplete-sequence timeout. */
  readonly timeoutMs: number;
}

export interface NativeInputDrain {
  readonly bytes: Uint8Array;
  readonly admissions: readonly NativeInputAdmission[];
  /** Lossless parser records emitted by current native bindings. */
  readonly events?: readonly NativeInputRecord[];
}

export interface NativeInputTarget {
  readonly session: string;
  readonly node: string;
  readonly generation: string;
}

export interface NativeHitTestReceipt {
  readonly sequence: string;
  readonly admissionId: string | null;
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly pointerId: string;
  readonly target: NativeInputTarget;
  readonly owner: NativeInputTarget;
  readonly column: number;
  readonly row: number;
  readonly visibleRect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly layer: "content" | "chrome" | "popover" | "modal" | "system";
  readonly paintOrder: number;
  readonly captured: boolean;
  /** Rust-owned policy: false inside actionable elements, where a press must not start selection. */
  readonly selectionStartAllowed: boolean;
}

export type NativeInputCaretAffinity = "leading" | "trailing";

export interface NativeInputCaretQuery {
  readonly hitTest: NativeHitTestReceipt;
  readonly expectedTarget: NativeInputTarget;
  readonly expectedDisplayedValue: string;
}

/** Structural source-map boundary; raw or mapped callers must not assume display-value authority. */
export interface NativeInputCaretCandidate {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly target: NativeInputTarget;
  readonly sourceOffsetUtf16: number;
  readonly affinity: NativeInputCaretAffinity;
}

export interface NativeInputRecord {
  readonly sequence: string;
  readonly routeGeneration: string;
  /** Native parser sequence-start byte offset; null when the event has no stream offset. */
  readonly inputOffset?: string | null;
  /** When the report's first byte was read from the terminal. */
  readonly arrivedAtMs?: number;
  readonly event: InputEvent;
  readonly target: NativeInputTarget | null;
}

/**
 * A declaration or condition of an attached style program the native evaluator could not honour,
 * reported once per (program, code). `handle` is the decimal native node id the program was attached to.
 */
export interface NativeStyleDiagnostic {
  readonly handle: string;
  readonly programId: number;
  readonly candidate: string;
  readonly property: string;
  readonly value: string;
  readonly code: string;
  readonly reason: string;
  readonly remedy: string;
}

export interface NativeSemanticEvent {
  readonly kind: "commit";
  readonly transaction: string;
  readonly nodeCount: number;
  readonly applied?: NativeAppliedCommit;
  /** Style diagnostics drained since the previous commit event, oldest first. */
  readonly styleDiagnostics?: readonly NativeStyleDiagnostic[];
}

export interface NativeResizeAcknowledgement {
  readonly columns: number;
  readonly rows: number;
  readonly sequence: string;
  readonly woke: boolean;
}

/**
 * Rust worker phase durations for one accepted commit, in whole microseconds
 * on one Rust monotonic clock. Exactly one phase runs at a time, so the phases
 * partition the measured commit path and sum to `totalMicros`. They are
 * unrelated to any JavaScript clock.
 */
export interface NativeCompletionReceipt {
  /** Style-state evidence and the accepted mutation batch. */
  readonly applyMicros: number;
  /** Resolving retained style into the frame's paint list. */
  readonly styleMicros: number;
  /** Layout solve, interaction geometry, and hit regions. */
  readonly layoutMicros: number;
  /** Graphics planning and lowering paint to the composed screen. */
  readonly compositionMicros: number;
  /** Selection overlay and the screen diff against the previous frame. */
  readonly damageMicros: number;
  /** ANSI encoding and the terminal write. */
  readonly outputMicros: number;
  /** Event, applied-frame, and observable assembly with resident accounting. */
  readonly receiptMicros: number;
  /** Output-queue waits, publication, and ready signaling. */
  readonly schedulingMicros: number;
  readonly totalMicros: number;
  /** Bytes the commit's frame sent to the terminal; null on artifacts that do not count them. */
  readonly outputBytes: number | null;
  /** Read after the frame; null on artifacts that do not count them. */
  readonly caches: NativePixelCaches | null;
}

/** How a cache was used since the session started. */
export interface NativeCacheCounters {
  /** Lookups that found their entry. */
  readonly hits: number;
  /** Lookups that had to build it. */
  readonly misses: number;
  /** Entries dropped to stay within the bounds. */
  readonly evictions: number;
}

/** The caches that text and surfaces drawn as pixels go through. */
export interface NativePixelCaches {
  /** Lines of text already shaped. */
  readonly lines: NativeCacheCounters;
  /** Glyphs already rasterized. */
  readonly glyphs: NativeCacheCounters;
  /** Surfaces already rasterized. */
  readonly rasters: NativeCacheCounters;
}

/**
 * Non-fatal notice that the latest frame rendered a styling choice approximately
 * (for example group opacity over the terminal's unknown default background).
 */
export interface NativeFrameWarning {
  readonly code: string;
  /** Paint source order the warning concerns, as a decimal string. */
  readonly sourceOrder: string;
  /** Human-readable explanation, including the remedy. */
  readonly message: string;
}

export interface NativeSessionDiagnostics {
  readonly disposed: boolean;
  readonly pendingEvents: number;
  readonly pendingInputEvents: number;
  readonly pendingOutputBytes: number;
  readonly wakeCount: number;
  readonly lastFrameRevision: string | null;
  /** Warnings of the latest frame; empty when the frame rendered exactly as authored. */
  readonly frameWarnings: readonly NativeFrameWarning[];
}

export interface NativeSessionHandle {
  /** Verified identity of the artifact that created this session. */
  readonly artifactIdentity?: NativeArtifactIdentity;
  readonly headless?: boolean;
  /** Generation-stamped native terminal facts, refreshed after route binds and resizes. */
  readonly terminalObservation?: () => NativeTerminalObservation | null;
  /** Bind positive native graphics evidence to the host's current route identity. */
  readonly bindHostRouteWitness?: (
    witness: Readonly<{
      readonly route: string;
      readonly routeGeneration: string;
      readonly epoch: string;
    }> | null,
  ) => boolean;
  /** Resolves only after the native worker writes and flushes the lease command. */
  readonly setMouseModeLease?: (request: NativeMouseModeLeaseRequest) => Promise<void>;
  /**
   * Writes one complete control sequence (an OSC 52 clipboard write, a notification), already
   * wrapped for the terminal's route, serialized with frames. Resolves after the sequence is
   * written; terminals send no acceptance reply. Throws when the session does not take it.
   */
  readonly writeTerminalSequence?: (sequence: Uint8Array) => Promise<void>;
  /** Split-footer terminal only: resize the footer; resolves once the terminal bytes are written. */
  readonly setFooterRows?: (rows: number) => Promise<void>;
  /**
   * Split-footer terminal only: append finished rows to the scrollback above the footer. `ticket`,
   * higher than those before, is what `wroteAbove` is asked with. `footerRows` and `transaction` go
   * with rows painted from views held out of a frame, the last of which that transaction committed:
   * until then the footer stays as it was, and it gets that height and the frame in the same write.
   */
  readonly writeAbove?: (
    rows: readonly string[],
    ticket?: number,
    footerRows?: number,
    transaction?: string,
  ) => Promise<void>;
  /** Whether the terminal took the rows of that write; answers after `dispose` too. */
  readonly wroteAbove?: (ticket: number) => boolean;
  /**
   * Split-footer terminal only, for an app that closes: rows still to be written above the footer no
   * longer wait for what the terminal was asked.
   */
  readonly endFooterAnswers?: () => void;
  /**
   * Split-footer terminal only: after a width change, swap the `replaced` rows above the footer for
   * `rows` from `kept` on. When they no longer fit on screen, or `replaced` is `null`, the screen
   * and scrollback are cleared and all of `rows` written again.
   */
  readonly rewriteAbove?: (
    replaced: readonly string[] | null,
    rows: readonly string[],
    kept: number,
  ) => Promise<void>;
  /** Split-footer terminal only: clear the screen and scrollback. */
  readonly clearScrollback?: () => Promise<void>;
  /** Restores every terminal mode the session owns for job control; blocks until restored. */
  readonly suspendTerminal?: () => void;
  /** Takes the terminal modes back after `suspendTerminal`; blocks until they are held. */
  readonly resumeTerminal?: () => void;
  /**
   * Says every held terminal mode again and forgets the screen; the next frame must be complete. A
   * terminal that was only `resized`, to a size it had before, still has the split footer.
   */
  readonly replayTerminalModes?: (resized: boolean) => Promise<void>;
  /** Reads native worker restoration evidence; disposal success is not restoration proof. */
  readonly mouseModeRestoreStatus?: () => NativeMouseModeRestoreStatus;
  /**
   * Arms opt-in Rust phase receipts for commits admitted afterwards. Arming never
   * changes commit events, output, or their order.
   */
  readonly enableCompletionReceipts?: () => void;
  /**
   * Reads the retained phase receipt for one completed commit transaction. `null`
   * means none is retained: the commit predates arming, failed, or was evicted by
   * the per-session bound. Throws when receipts were never armed.
   */
  readonly completionReceipt?: (transaction: string) => NativeCompletionReceipt | null;
  /** Warnings the latest native frame raised; absent on artifacts that predate them. */
  readonly lastFrameWarnings?: () => readonly NativeFrameWarning[];
  /** Read current native vector graphics evidence for the bound host route; null means unknown. */
  readonly nativeVectorGraphicsEvidence?: () => Readonly<{
    readonly route: string;
    readonly routeGeneration: string;
    readonly epoch: string;
    readonly nativeSessionGeneration: string;
    readonly nativeRouteGeneration: string;
    readonly resizeGeneration: string;
  }> | null;
  /** Ends the session. With `waitMs`, an unfinished shutdown throws after about that long. */
  dispose(waitMs?: number): void;
  close(): void;
  isDisposed(): boolean;
  /** Select Rust layout preparation before terminal presentation, before the first commit. */
  readonly deferPresentation?: () => void;
  /** Settle an exact prepared transaction without writing a discarded candidate. */
  readonly presentCommit?: (transaction: string, discard: boolean) => Promise<void>;
  commit(bytes: Uint8Array): NativeCommitAcknowledgement;
  readonly commitWithContext?: (
    bytes: Uint8Array,
    context: NativeCommitContext,
  ) => NativeCommitAcknowledgement;
  /** Rust-owned style-transition admission and sampling. */
  readonly startMotion?: (request: NativeMotionStartRequest) => NativeMotionStart | null;
  readonly pollMotion?: (maximum: number) => readonly NativeMotionFrame[];
  readonly nextMotionWake?: () => string | null;
  /** Relative delay to the next native motion deadline, in microseconds. */
  readonly motionWakeDelayMicros?: () => string | null;
  /** Whether the next animation frame should wait for a terminal behind a slow link. */
  readonly motionWakeHeld?: () => boolean;
  readonly pendingMotion?: () => number;
  readonly commitMotionFrame?: (
    identity: string,
    generation: string,
    sequence: string,
    transaction: string,
    accepted: boolean,
  ) => NativeMotionCommitAcknowledgement;
  readonly cancelMotion?: (identity: string, generation: string) => boolean;
  /** Test-only: freeze the engine motion clock and advance it by `millis`. */
  readonly testAdvanceMotionClock?: (millis: number) => void;
  drainEvents(maximum: number): readonly NativeSemanticEvent[];
  pendingEvents(): number;
  /** Number of completed commit records available without waiting on the worker. */
  readonly pendingReadyEvents?: () => number;
  /** One-shot transaction witness for the most recently drained commit failure. */
  readonly failedCommitTransaction?: () => string | null;
  /** Whether the most recently drained commit failure needs a full frame. */
  readonly failedCommitRequiresRecovery?: () => boolean;
  /** Live transaction barrier while native output awaits a full-frame recovery. */
  readonly outputRecoveryTransaction?: () => string | null;
  /** Wait for one exact commit completion at the synchronous compatibility boundary. */
  readonly waitForCommit?: (transaction: string) => boolean;
  feedInput(bytes: Uint8Array): number;
  readonly feedInputWithAdmission?: (bytes: Uint8Array) => NativeInputFeedAcknowledgement;
  readonly pendingInputDeadline?: () => NativeInputDeadlineMetadata;
  readonly advanceInput?: (generation: string) => NativeInputFeedAcknowledgement;
  /** Admit a native EOF record without handing bytes to a second parser. */
  readonly eof?: () => NativeInputFeedAcknowledgement;
  /** Admit a normalized native process signal. */
  readonly signal?: (signal: InputSignal) => NativeInputFeedAcknowledgement;
  /** Admit a native IME composition phase. */
  readonly composition?: (
    phase: InputCompositionPhase,
    preedit: string,
    cursor: number,
  ) => NativeInputFeedAcknowledgement;
  drainInputEvents(maximum: number): Uint8Array;
  readonly drainInputEventsWithProvenance?: (maximum: number) => NativeInputDrain;
  pendingInputEvents(): number;
  /** Number of completed input records available without waiting on the worker. */
  readonly pendingReadyInputEvents?: () => number;
  resize(columns: number, rows: number): NativeResizeAcknowledgement;
  drainOutput(maximum: number): Uint8Array;
  /** Read the next output record witness without consuming bytes. */
  readonly peekOutputWithProvenance?: () => NativeOutputChunk | null;
  /** Drain bytes only from the next commit-framed output record. */
  readonly drainOutputWithProvenance?: (maximum: number) => NativeOutputChunk | null;
  pendingOutput(): number;
  lastFrameRevision(): string | null;
  readonly lastAppliedCommit?: () => NativeAppliedCommit | null;
  /** What takes the pointer at a cell; the offsets say where in the cell it is, in 256ths. */
  readonly hitTest?: (
    column: number,
    row: number,
    pointerId?: string | null,
    offsetColumn?: number,
    offsetRow?: number,
  ) => NativeHitTestReceipt | null;
  /** Query a structural source-map caret candidate for the exact applied hit receipt. */
  readonly inputCaretAt?: (query: NativeInputCaretQuery) => NativeInputCaretCandidate | null;
  readonly snapshot?: () => NativeAuthoritySnapshot | null;
  /**
   * Internal. Paint a detached subtree at `columns` into styled rows (SGR present, no cursor
   * movement, coloured like the live frame). `node` is the host handle of the subtree root; the
   * session must have committed a frame. Rows come back in a single call; nothing is written to
   * the terminal.
   */
  readonly paintDetached?: (node: NativeInputTarget, columns: number) => readonly string[];
  /**
   * Select the one node whose style producers Rust captures from its next class
   * lowering on, or `null` to disable. Opt-in, bounded, redacted, and stale-safe.
   */
  readonly selectStyleInspection?: (target: NativeInputTarget | null) => void;
  /** Read the selected node's published producer evidence for one exact publication. */
  readonly readStyleInspection?: (query: NativeStyleInspectionQuery) => NativeStyleInspectionRead;
  /**
   * Arm or disarm frame-producer inspection for commits admitted afterwards.
   * Opt-in, bounded, redacted, and never retroactive.
   */
  readonly enableFrameInspection?: (enabled: boolean) => void;
  /** Read the engine producer counts published for one exact commit. */
  readonly readFrameInspection?: (query: NativeFrameInspectionQuery) => NativeFrameInspectionRead;
  diagnostics(): NativeSessionDiagnostics;
  setWakeHandler(handler: (() => void) | null): void;
  wakeCount(): number;
}
