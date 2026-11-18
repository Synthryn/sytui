import {
  NativeOrchestratorAdmission,
  type NativeOrchestratorAdmissionOptions,
} from "./native-orchestrator-admission.ts";
import type {
  NativeOrchestratorOptions,
  NativeOrchestratorReconcileReason,
} from "./native-orchestrator-contract.ts";
import type { NativeMotionOrchestrator } from "./native-motion-orchestrator.ts";
import type { NativeRecoveryFence } from "./native-recovery-fence.ts";
import { cloneNativeReconcileReason } from "./native-orchestrator-reason.ts";
import { NativeSliceScheduler } from "./native-scheduler.ts";
import type { NativeSessionOwnership } from "./native-session-types.ts";
import { omitUndefinedFor } from "../runtime/optional.ts";

export interface NativeOrchestratorSchedulerFactoryOptions {
  readonly options: NativeOrchestratorOptions;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly maxPending: number;
  readonly recoveryFence: NativeRecoveryFence<NativeOrchestratorReconcileReason>;
  readonly motion: NativeMotionOrchestrator;
  readonly isClosed: () => boolean;
  readonly latestReason: () => NativeOrchestratorReconcileReason;
  readonly scheduleFatalDisposal: (error?: unknown) => void;
  readonly recordError: (error: unknown) => void;
  readonly routeInput: NonNullable<NativeOrchestratorOptions["onInput"]>;
  readonly routeInputRecords: NonNullable<NativeOrchestratorOptions["onInputRecords"]>;
  readonly beforeSessionDispose: () => void | Promise<void>;
}

interface NativeOrchestratorSchedulerFactoryResult {
  readonly admission: NativeOrchestratorAdmission<NativeOrchestratorReconcileReason>;
  readonly slice: NativeSliceScheduler;
}

export function createNativeOrchestratorSchedulers(
  factory: NativeOrchestratorSchedulerFactoryOptions,
): NativeOrchestratorSchedulerFactoryResult {
  const { options } = factory;
  let admission!: NativeOrchestratorAdmission<NativeOrchestratorReconcileReason>;
  admission = new NativeOrchestratorAdmission({
    maxPending: factory.maxPending,
    recoveryFence: factory.recoveryFence,
    snapshotReason: cloneNativeReconcileReason,
    onCommitAdmitted: options.onCommitAdmitted,
    onCommitFailure: (transaction, recoveryRequired, error) => {
      factory.motion.cancelForCommit(transaction);
      return options.onCommitFailure?.(transaction, recoveryRequired, error);
    },
    onCommitAcknowledged:
      options.onCommitAcknowledged === undefined
        ? undefined
        : async (acknowledgement, reason, applied, kind, submission) => {
            factory.motion.settleCommit(acknowledgement.transaction);
            await options.onCommitAcknowledged?.(
              acknowledgement,
              reason,
              applied,
              kind,
              submission,
            );
          },
    scheduleFatalDisposal: factory.scheduleFatalDisposal,
    recordError: factory.recordError,
  } satisfies NativeOrchestratorAdmissionOptions<NativeOrchestratorReconcileReason>);
  const slice = new NativeSliceScheduler(
    omitUndefinedFor({
      session: options.session,
      sessionOwnership: factory.sessionOwnership,
      maxDrain: options.maxDrain,
      signal: options.signal,
      scheduleMacrotask: options.scheduleMacrotask,
      callbackRegistry: undefined,
      priority: options.priority,
      onEvents: async (events) => {
        if (factory.isClosed()) return;
        for (const event of events) {
          factory.motion.settleCommit(event.transaction);
          if (event.styleDiagnostics !== undefined) {
            options.onStyleDiagnostics?.(event.styleDiagnostics);
          }
        }
        await admission.onAppliedEvents(events);
      },
      onInput:
        options.onInput === undefined && options.callbackRegistry === undefined
          ? undefined
          : factory.routeInput,
      onInputRecords: options.onInputRecords === undefined ? undefined : factory.routeInputRecords,
      onCommitAdmitted: (acknowledgement, submission, recoveryFor) =>
        admission.recordCommitAdmission(
          acknowledgement,
          factory.latestReason(),
          submission,
          recoveryFor,
        ),
      onCommitFailure: (transaction, recoveryRequired, error) =>
        admission.handleCommitFailure(transaction, recoveryRequired, error),
      onTerminalFailure: factory.scheduleFatalDisposal,
      onOutputPending: options.onOutputPending,
      beforeSessionDispose: factory.beforeSessionDispose,
      onError: (error) => factory.recordError(error),
      onDrainError: (error) => factory.recordError(error),
    }),
  );
  return { admission, slice };
}
