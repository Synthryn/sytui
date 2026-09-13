import type { MutationTransactionAllocator, NativeMotionIntent } from "@sytui/jsx";

import type { NativeCallbackRegistry } from "./callback-registry.ts";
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
  NativeCommitSubmission,
  NativeResizeAcknowledgement,
  NativeSessionHandle,
} from "./native.ts";
import { snapshotNativeCommitSubmission } from "./native-recovery-snapshot.ts";
import { isNativeUint8Array } from "./native-safe.ts";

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

export type NativeOrchestratorReconcileOutput =
  | NativeOrchestratorReconcileResult
  | NativeOrchestratorReconcileSubmission
  | null;

/** Dependencies shared by ordinary reconciliation and future motion paths. */
export interface NativeOrchestratorReconcileContext {
  readonly transactionAllocator: MutationTransactionAllocator;
}

export type NativeOrchestratorReconcileReason =
  | Readonly<{ readonly kind: "initial" }>
  | Readonly<{ readonly kind: "source"; readonly commit: NativeOrchestratorSourceCommit }>
  | Readonly<{ readonly kind: "native"; readonly events: readonly unknown[] }>;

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
  dispose(): void;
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
  readonly callbackRegistry?: NativeCallbackRegistry;
  /** Routes native terminal input through the host's semantic interaction boundary. */
  readonly onInput?: NativeSliceInputHandler;
  /** Routes lossless parser records through the host interaction boundary. */
  readonly onInputRecords?: NativeSliceInputRecordHandler;
  /** Initial queue preference; the public facade drains applied commits first. */
  readonly priority?: NativeSlicePriority;
  /** Records an accepted mutation before its native commit event is drained. */
  readonly onCommitAdmitted?: (
    acknowledgement: NativeCommitAcknowledgement,
    submission?: NativeSliceCommitSubmission,
    recoveryFor?: string,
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
  /** Rejects a reconciled submission invalidated before native admission. */
  readonly shouldAdmitCommit?: (submission: NativeCommitSubmission | Uint8Array) => boolean;
  /** Observes a mutation only after native frame application and output admission. */
  readonly onCommitAcknowledged?: (
    acknowledgement: NativeCommitAcknowledgement,
    reason: NativeOrchestratorReconcileReason,
    applied: NativeAppliedCommit,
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
  readonly signal?: AbortSignal;
  readonly columns?: number;
  readonly rows?: number;
  readonly maxPending?: number;
  readonly maxDrain?: number;
  readonly scheduleMacrotask?: (task: () => void) => void;
  readonly onError?: (error: unknown) => void | Promise<void>;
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
  if (!isNativeMotionIntentCollection(result.motionIntents)) {
    throw new TypeError("native reconciler returned an invalid motion intent collection");
  }
  return Object.freeze({
    submission: snapshotReconcileSubmission(result.submission),
    motionIntents: Object.freeze([...result.motionIntents]),
  });
}

function isNativeMotionIntentCollection(value: unknown): boolean {
  return Array.isArray(value);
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
