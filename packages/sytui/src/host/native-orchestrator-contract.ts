import type {
  MutationTransactionAllocator,
  NativeMotionIntent,
  SliceHandle,
} from "../jsx/index.ts";

import type { NativeCallbackRegistry } from "./callback-registry.ts";
import type { NativeStyleDiagnostic } from "./native-public-types.ts";
import type {
  NativeSliceCommitRecovery,
  NativeSliceCommitSubmission,
  NativeSliceDrainReport,
  NativeSliceInputHandler,
  NativeSliceInputRecordHandler,
  NativeSlicePriority,
} from "./native-scheduler.ts";
import type {
  NativeAppliedCommit,
  NativeCommitAcknowledgement,
  NativeCommitContext,
  NativeCommitSubmission,
  NativeResizeAcknowledgement,
  NativeSessionHandle,
} from "./native.ts";
import { snapshotNativeCommitSubmission } from "./native-recovery-snapshot.ts";
import { snapshotNativeMotionIntents } from "./native-motion-intent-snapshot.ts";
import type { NativeRenderFeedbackLoop } from "./native-render-feedback.ts";
import { isNativeUint8Array } from "../runtime/native-safe.ts";

export interface NativeOrchestratorSourceChange {
  readonly kind: "controller" | "local-action" | "source" | "stream";
  readonly source?: string;
}

export interface NativeOrchestratorSourceCommit {
  readonly revision: bigint;
  readonly changes: readonly NativeOrchestratorSourceChange[];
}

/** Structural source boundary used by the host bridge. */
export interface NativeOrchestratorSource {
  subscribe(listener: (commit: NativeOrchestratorSourceCommit) => void): () => void;
  whenIdle(): Promise<void>;
  dispose(): void;
}

export type NativeOrchestratorReconcileSubmission = NativeCommitSubmission | Uint8Array;

/** Host-only result that keeps deferred motion work attached to its commit. */
export interface NativeOrchestratorReconcileResult {
  readonly submission: NativeOrchestratorReconcileSubmission | null;
  readonly motionIntents: readonly NativeMotionIntent[];
}

/** Generation-safe completion witness for one lifecycle-owned motion. */
export interface NativeMotionSettlement {
  readonly identity: string;
  readonly handle: SliceHandle;
  readonly lifecycle: "enter" | "exit";
}

export type NativeOrchestratorReconcileOutput =
  | NativeOrchestratorReconcileResult
  | NativeOrchestratorReconcileSubmission
  | null;

/** Dependencies handed to each reconciliation. */
export interface NativeOrchestratorReconcileContext {
  readonly transactionAllocator: MutationTransactionAllocator;
}

export type NativeOrchestratorReconcileReason =
  | Readonly<{ readonly kind: "initial" }>
  | Readonly<{ readonly kind: "source"; readonly commit: NativeOrchestratorSourceCommit }>
  | Readonly<{ readonly kind: "native"; readonly events: readonly unknown[] }>;

export type NativeCommitAdmissionKind = "reconciliation" | "motion";

export interface NativeOrchestratorReconciler {
  reconcile(
    reason: NativeOrchestratorReconcileReason,
    context: NativeOrchestratorReconcileContext,
  ): NativeOrchestratorReconcileOutput | Promise<NativeOrchestratorReconcileOutput>;
  dispose(): void;
}

export interface NativeOrchestratorScheduler {
  readonly closed: boolean;
  readonly pending: boolean;
  readonly lastError: unknown;
  whenIdle(): Promise<void>;
  flush(): Promise<void>;
  /** Request shutdown without waiting for callbacks or native resource release. */
  dispose(): void;
  /** Join shutdown outside input callbacks; reentrant calls reject with a remedy. */
  disposeAsync(): Promise<void>;
  resize(columns: number, rows: number): void;
  wake(): Promise<NativeSliceDrainReport>;
}

export type NativeOrchestratorResizeOrigin = "control" | "physical";

export interface NativeOrchestratorOptions {
  readonly session: NativeSessionHandle;
  readonly source: NativeOrchestratorSource;
  readonly sessionOwnership?: "app" | "caller";
  readonly reconciler: NativeOrchestratorReconciler;
  /** Allocator shared by ordinary reconciliation and native motion work. */
  readonly transactionAllocator?: MutationTransactionAllocator;
  /** Hands non-empty motion work to its owner before the submission can be admitted. */
  readonly onMotionIntents?: (
    result: NativeOrchestratorReconcileResult,
    reason: NativeOrchestratorReconcileReason,
  ) => void | Promise<void>;
  /** Reports a generation-safe lifecycle motion completion. */
  readonly onMotionSettled?: (settlement: NativeMotionSettlement) => void;
  readonly callbackRegistry?: NativeCallbackRegistry;
  /** Routes native terminal input through the host's semantic interaction boundary. */
  readonly onInput?: NativeSliceInputHandler;
  /** Routes lossless parser records through the host interaction boundary. */
  readonly onInputRecords?: NativeSliceInputRecordHandler;
  /** Initial queue preference; the public facade drains applied commits first. */
  readonly priority?: NativeSlicePriority;
  /** Receives the style diagnostics native evaluation reported with each drained commit event. */
  readonly onStyleDiagnostics?: (diagnostics: readonly NativeStyleDiagnostic[]) => void;
  /** Records an accepted mutation before its native commit event is drained. */
  readonly onCommitAdmitted?: (
    acknowledgement: NativeCommitAcknowledgement,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
    kind?: NativeCommitAdmissionKind,
  ) => void;
  /**
   * Settles an admitted mutation when native output fails before its event.
   * A recovery-required failure is terminal unless this returns an admitted
   * recovery submission; an admitted full-frame failure is always terminal.
   */
  readonly onCommitFailure?: (
    transaction: string | null,
    recoveryRequired?: boolean,
    error?: unknown,
  ) => NativeSliceCommitRecovery | null | undefined | void;
  /**
   * Rejects a reconciled submission invalidated before native admission. `admitted` is the context
   * of the last submission handed to the engine, if it had one.
   */
  readonly shouldAdmitCommit?: (
    submission: NativeCommitSubmission | Uint8Array,
    admitted?: NativeCommitContext,
  ) => boolean;
  /** Observes a mutation only after native frame application and output admission. */
  readonly onCommitAcknowledged?: (
    acknowledgement: NativeCommitAcknowledgement,
    reason: NativeOrchestratorReconcileReason,
    applied: NativeAppliedCommit,
    kind?: NativeCommitAdmissionKind,
    submission?: NativeCommitSubmission | Uint8Array,
  ) => void | Promise<void>;
  /** Observes control-plane resize acknowledgements before their event drains. */
  readonly onResizeAcknowledged?: (
    acknowledgement: NativeResizeAcknowledgement,
    origin: NativeOrchestratorResizeOrigin,
  ) => void | Promise<void>;
  /** Flushes output produced by a final active native drain before teardown. */
  readonly beforeSessionDispose?: () => void | Promise<void>;
  /** Reports a terminal native failure before orchestrator disposal begins. */
  readonly onTerminalFailure?: (error: unknown) => void;
  /** Drains native output produced without a commit event, such as deferred upload frames. */
  readonly onOutputPending?: () => void | Promise<void>;
  /** Runs before each drain without a commit: a wake can stand for a changed drawing route. */
  readonly onNativeWake?: () => void;
  /** Runs for each wake while a write waits for a terminal that has stopped reading. */
  readonly onOutputStopped?: () => void;
  readonly signal?: AbortSignal;
  readonly columns?: number;
  readonly rows?: number;
  readonly maxPending?: number;
  readonly maxDrain?: number;
  readonly scheduleMacrotask?: (task: () => void) => void;
  /** Schedules one native motion deadline; the return value cancels it. */
  readonly scheduleMotionWake?: (delayMs: number, task: () => void) => () => void;
  readonly onError?: (error: unknown) => void | Promise<void>;
  /**
   * Reports once per streak that the render keeps invalidating its own source, so an idle app
   * commits forever and starves everything that waits for quiet. Development diagnostic only.
   */
  readonly onRenderFeedbackLoop?: (loop: NativeRenderFeedbackLoop) => void;
}

const EMPTY_NATIVE_MOTION_INTENTS: readonly NativeMotionIntent[] = Object.freeze([]);

/** Snapshot reconciler-owned values into one immutable host result. */
export function normalizeNativeOrchestratorReconcileResult(
  result: NativeOrchestratorReconcileOutput,
): NativeOrchestratorReconcileResult {
  if (!isNativeOrchestratorReconcileResult(result)) {
    return Object.freeze({
      submission: snapshotReconcileSubmission(result),
      motionIntents: EMPTY_NATIVE_MOTION_INTENTS,
    });
  }
  return Object.freeze({
    submission: snapshotReconcileSubmission(result.submission),
    motionIntents: snapshotNativeMotionIntents(result.motionIntents),
  });
}

function isNativeOrchestratorReconcileResult(
  value: NativeOrchestratorReconcileOutput,
): value is NativeOrchestratorReconcileResult {
  if (value === null || typeof value !== "object" || isNativeUint8Array(value)) return false;
  return Object.hasOwn(value, "submission") && Object.hasOwn(value, "motionIntents");
}

function snapshotReconcileSubmission(
  submission: NativeOrchestratorReconcileSubmission | null,
): NativeOrchestratorReconcileSubmission | null {
  return submission === null ? null : snapshotNativeCommitSubmission(submission).submission;
}

/** Validates an optional positive-integer option, falling back to its default. */
export function bounded(value: number | undefined, fallback: number, name: string): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return candidate;
}

export interface NativeOrchestratorPendingResize {
  readonly columns: number;
  readonly rows: number;
  readonly origin: NativeOrchestratorResizeOrigin;
}
