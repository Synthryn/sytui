import { getNativeInputPublicationTransport } from "./host/native-input-publication-private.ts";
import { createNativeOrchestrator } from "./host/native-orchestrator.ts";
import type {
  NativeInteractionRouteBridge,
  NativeOrchestrator,
  NativeOrchestratorOptions,
  NativeOrchestratorSource,
  NativeMotionSettlement,
  NativeSessionHandle,
  NativeSessionOwnership,
  NativeSliceInputRecordHandler,
} from "./host/index.ts";

interface NativeFacadeOrchestratorOptions {
  readonly beforeSessionDispose: NonNullable<NativeOrchestratorOptions["beforeSessionDispose"]>;
  readonly columns: number;
  readonly onCommitAcknowledged: NonNullable<NativeOrchestratorOptions["onCommitAcknowledged"]>;
  readonly onCommitAdmitted: NonNullable<NativeOrchestratorOptions["onCommitAdmitted"]>;
  readonly onCommitFailure: NonNullable<NativeOrchestratorOptions["onCommitFailure"]>;
  readonly onTerminalFailure: NonNullable<NativeOrchestratorOptions["onTerminalFailure"]>;
  readonly onStyleDiagnostics?: NativeOrchestratorOptions["onStyleDiagnostics"];
  readonly onOutputPending: NonNullable<NativeOrchestratorOptions["onOutputPending"]>;
  readonly onNativeWake: NonNullable<NativeOrchestratorOptions["onNativeWake"]>;
  readonly onOutputStopped: NonNullable<NativeOrchestratorOptions["onOutputStopped"]>;
  readonly onError: NativeOrchestratorOptions["onError"];
  readonly onInput: NativeOrchestratorOptions["onInput"];
  readonly onInputRecords: NativeSliceInputRecordHandler | undefined;
  readonly onMotionSettled?: (settlement: NativeMotionSettlement) => void;
  readonly onResizeAcknowledged: NativeOrchestratorOptions["onResizeAcknowledged"];
  readonly reconciler: NativeOrchestratorOptions["reconciler"];
  readonly routeBridge: NativeInteractionRouteBridge | null;
  readonly rows: number;
  readonly session: NativeSessionHandle;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly source: NativeOrchestratorSource;
  readonly transactionAllocator: NonNullable<NativeOrchestratorOptions["transactionAllocator"]>;
  readonly shouldAdmitCommit?: NativeOrchestratorOptions["shouldAdmitCommit"];
}

export function createNativeFacadeOrchestrator(
  options: NativeFacadeOrchestratorOptions,
): NativeOrchestrator {
  const onInput = options.routeBridge === null ? undefined : options.onInput;
  const onInputRecords = options.routeBridge === null ? undefined : options.onInputRecords;
  const onResizeAcknowledged =
    options.routeBridge === null ? undefined : options.onResizeAcknowledged;
  const orchestrator = createNativeOrchestrator({
    session: options.session,
    sessionOwnership: options.sessionOwnership,
    source: options.source,
    transactionAllocator: options.transactionAllocator,
    reconciler: options.reconciler,
    ...(onInput === undefined ? {} : { onInput }),
    ...(onInputRecords === undefined ? {} : { onInputRecords }),
    ...(options.onMotionSettled === undefined ? {} : { onMotionSettled: options.onMotionSettled }),
    ...(onResizeAcknowledged === undefined ? {} : { onResizeAcknowledged }),
    onCommitAdmitted: options.onCommitAdmitted,
    onCommitFailure: options.onCommitFailure,
    onTerminalFailure: options.onTerminalFailure,
    ...(options.onStyleDiagnostics === undefined
      ? {}
      : { onStyleDiagnostics: options.onStyleDiagnostics }),
    onOutputPending: options.onOutputPending,
    onNativeWake: options.onNativeWake,
    onOutputStopped: options.onOutputStopped,
    ...(options.shouldAdmitCommit === undefined
      ? {}
      : { shouldAdmitCommit: options.shouldAdmitCommit }),
    onCommitAcknowledged: options.onCommitAcknowledged,
    priority: "commit",
    beforeSessionDispose: options.beforeSessionDispose,
    columns: options.columns,
    rows: options.rows,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  const transport = getNativeInputPublicationTransport(orchestrator);
  if (transport === null) throw new Error("native orchestrator has no input publication transport");
  transport.attachPublicationAuthority();
  return orchestrator;
}
