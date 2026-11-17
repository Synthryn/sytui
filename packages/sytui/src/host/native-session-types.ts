import type { TextWrapProvider } from "../jsx/index.ts";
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
}

export interface NativeInputParserOptions {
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
  ): { readonly events: unknown; readonly accepted: number; readonly remainder: Uint8Array };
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
  readonly create_sealed_executable?: (...args: readonly unknown[]) => unknown;
  readonly createSealedExecutable?: (...args: readonly unknown[]) => unknown;
  readonly NativeInputParser?: new (options?: NativeInputParserOptions) => NativeInputParserHandle;
  readonly NativeStyleRegistry?: new () => unknown;
  readonly StyleRegistry?: new () => unknown;
  readonly NativeMotionAuthoring?: new () => unknown;
  readonly MotionAuthoring?: new () => unknown;
  readonly wrap_window?: (...args: readonly unknown[]) => unknown;
  readonly wrapWindow?: (...args: readonly unknown[]) => unknown;
  readonly wrap_row_count?: (...args: readonly unknown[]) => unknown;
  readonly wrapRowCount?: (...args: readonly unknown[]) => unknown;
  readonly native_messages?: (...args: readonly unknown[]) => unknown;
  readonly nativeMessages?: (...args: readonly unknown[]) => unknown;
}

export interface NativeSessionValue extends Readonly<Record<string, unknown>> {
  readonly dispose: (...args: readonly unknown[]) => unknown;
  readonly isDisposed: (...args: readonly unknown[]) => unknown;
  readonly commit: (...args: readonly unknown[]) => unknown;
  readonly start_motion?: (...args: readonly unknown[]) => unknown;
  readonly startMotion?: (...args: readonly unknown[]) => unknown;
  readonly poll_motion?: (...args: readonly unknown[]) => unknown;
  readonly pollMotion?: (...args: readonly unknown[]) => unknown;
  readonly next_motion_wake?: (...args: readonly unknown[]) => unknown;
  readonly nextMotionWake?: (...args: readonly unknown[]) => unknown;
  readonly motion_wake_delay_micros?: (...args: readonly unknown[]) => unknown;
  readonly motionWakeDelayMicros?: (...args: readonly unknown[]) => unknown;
  readonly pending_motion?: (...args: readonly unknown[]) => unknown;
  readonly pendingMotion?: (...args: readonly unknown[]) => unknown;
  readonly commit_motion_frame?: (...args: readonly unknown[]) => unknown;
  readonly commitMotionFrame?: (...args: readonly unknown[]) => unknown;
  readonly cancel_motion?: (...args: readonly unknown[]) => unknown;
  readonly cancelMotion?: (...args: readonly unknown[]) => unknown;
  readonly test_advance_motion_clock?: (...args: readonly unknown[]) => unknown;
  readonly testAdvanceMotionClock?: (...args: readonly unknown[]) => unknown;
  readonly commit_with_context?: (...args: readonly unknown[]) => unknown;
  readonly commitWithContext?: (...args: readonly unknown[]) => unknown;
  readonly render_custom_surface?: (...args: readonly unknown[]) => unknown;
  readonly renderCustomSurface?: (...args: readonly unknown[]) => unknown;
  readonly drainEvents: (...args: readonly unknown[]) => unknown;
  readonly pendingEvents: (...args: readonly unknown[]) => unknown;
  readonly failed_commit_transaction?: (...args: readonly unknown[]) => unknown;
  readonly failedCommitTransaction?: (...args: readonly unknown[]) => unknown;
  readonly failed_commit_requires_recovery?: (...args: readonly unknown[]) => unknown;
  readonly failedCommitRequiresRecovery?: (...args: readonly unknown[]) => unknown;
  readonly output_recovery_transaction?: (...args: readonly unknown[]) => unknown;
  readonly outputRecoveryTransaction?: (...args: readonly unknown[]) => unknown;
  readonly pending_ready_events?: (...args: readonly unknown[]) => unknown;
  readonly pendingReadyEvents?: (...args: readonly unknown[]) => unknown;
  readonly defer_presentation?: (...args: readonly unknown[]) => unknown;
  readonly deferPresentation?: (...args: readonly unknown[]) => unknown;
  readonly present_commit?: (...args: readonly unknown[]) => unknown;
  readonly presentCommit?: (...args: readonly unknown[]) => unknown;
  readonly wait_for_commit?: (...args: readonly unknown[]) => unknown;
  readonly waitForCommit?: (...args: readonly unknown[]) => unknown;
  readonly feedInput: (...args: readonly unknown[]) => unknown;
  readonly feed_input_with_admission?: (...args: readonly unknown[]) => unknown;
  readonly feedInputWithAdmission?: (...args: readonly unknown[]) => unknown;
  readonly pending_input_deadline?: (...args: readonly unknown[]) => unknown;
  readonly pendingInputDeadline?: (...args: readonly unknown[]) => unknown;
  readonly advance_input?: (...args: readonly unknown[]) => unknown;
  readonly advanceInput?: (...args: readonly unknown[]) => unknown;
  readonly eof?: (...args: readonly unknown[]) => unknown;
  readonly signal?: (...args: readonly unknown[]) => unknown;
  readonly composition?: (...args: readonly unknown[]) => unknown;
  readonly drainInputEvents: (...args: readonly unknown[]) => unknown;
  readonly drain_input_events_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly drainInputEventsWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly pendingInputEvents: (...args: readonly unknown[]) => unknown;
  readonly pending_ready_input_events?: (...args: readonly unknown[]) => unknown;
  readonly pendingReadyInputEvents?: (...args: readonly unknown[]) => unknown;
  readonly resize: (...args: readonly unknown[]) => unknown;
  readonly drainOutput: (...args: readonly unknown[]) => unknown;
  readonly pendingOutput: (...args: readonly unknown[]) => unknown;
  readonly lastFrameRevision: (...args: readonly unknown[]) => unknown;
  readonly last_applied_commit?: (...args: readonly unknown[]) => unknown;
  readonly lastAppliedCommit?: (...args: readonly unknown[]) => unknown;
  readonly terminal_observation?: (...args: readonly unknown[]) => unknown;
  readonly terminalObservation?: (...args: readonly unknown[]) => unknown;
  readonly bind_host_route_witness?: (...args: readonly unknown[]) => unknown;
  readonly bindHostRouteWitness?: (...args: readonly unknown[]) => unknown;
  readonly native_vector_graphics_evidence?: (...args: readonly unknown[]) => unknown;
  readonly nativeVectorGraphicsEvidence?: (...args: readonly unknown[]) => unknown;
  readonly hit_test?: (...args: readonly unknown[]) => unknown;
  readonly hitTest?: (...args: readonly unknown[]) => unknown;
  readonly input_caret_at?: (...args: readonly unknown[]) => unknown;
  readonly inputCaretAt?: (...args: readonly unknown[]) => unknown;
  readonly select_style_inspection?: (...args: readonly unknown[]) => unknown;
  readonly selectStyleInspection?: (...args: readonly unknown[]) => unknown;
  readonly read_style_inspection?: (...args: readonly unknown[]) => unknown;
  readonly readStyleInspection?: (...args: readonly unknown[]) => unknown;
  readonly enable_frame_inspection?: (...args: readonly unknown[]) => unknown;
  readonly enableFrameInspection?: (...args: readonly unknown[]) => unknown;
  readonly read_frame_inspection?: (...args: readonly unknown[]) => unknown;
  readonly readFrameInspection?: (...args: readonly unknown[]) => unknown;
  readonly set_mouse_mode_lease?: (...args: readonly unknown[]) => unknown;
  readonly setMouseModeLease?: (...args: readonly unknown[]) => unknown;
  readonly write_clipboard_text?: (...args: readonly unknown[]) => unknown;
  readonly writeClipboardText?: (...args: readonly unknown[]) => unknown;
  readonly mouse_mode_restore_status?: (...args: readonly unknown[]) => unknown;
  readonly mouseModeRestoreStatus?: (...args: readonly unknown[]) => unknown;
  readonly enable_completion_receipts?: (...args: readonly unknown[]) => unknown;
  readonly enableCompletionReceipts?: (...args: readonly unknown[]) => unknown;
  readonly completion_receipt?: (...args: readonly unknown[]) => unknown;
  readonly completionReceipt?: (...args: readonly unknown[]) => unknown;
  readonly last_frame_warnings?: (...args: readonly unknown[]) => unknown;
  readonly lastFrameWarnings?: (...args: readonly unknown[]) => unknown;
  readonly snapshot?: (...args: readonly unknown[]) => unknown;
  readonly peek_output_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly peekOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly drain_output_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly drainOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly setWakeHandler: (...args: readonly unknown[]) => unknown;
  readonly wakeCount: (...args: readonly unknown[]) => unknown;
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
  | "writeClipboardText"
  | "mouseModeRestoreStatus"
  | "lastFrameWarnings"
  | "enableCompletionReceipts"
  | "completionReceipt"
  | "hitTest"
  | "inputCaretAt"
  | "selectStyleInspection"
  | "readStyleInspection"
  | "enableFrameInspection"
  | "readFrameInspection"
  | "snapshot"
  | "startMotion"
  | "pollMotion"
  | "nextMotionWake"
  | "motionWakeDelayMicros"
  | "pendingMotion"
  | "commitMotionFrame"
  | "cancelMotion"
  | "testAdvanceMotionClock"
  | "peekOutputWithProvenance"
  | "drainOutputWithProvenance"
>;
