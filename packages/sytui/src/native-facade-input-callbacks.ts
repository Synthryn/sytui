import type { DirectInputHooks } from "./direct-event-types.ts";
import { nativeSessionOptionalInputCapabilities } from "./host/native.ts";
import { createInputArrivalLog, type InputArrivalLog } from "./host/input-arrival-log.ts";
import type { InputArrivalRange } from "./host/host-node-contracts.ts";
import type {
  InputCompositionPhase,
  InputSignal,
  NativeCommitEvidence,
  NativeInputAdmission,
  NativeInputDeadline,
  NativeInputRecord,
  NativeInteractionRouteBridge,
  NativeOrchestrator,
  NativeSessionHandle,
  NodeTerminalNativeInputResult,
  SemanticEventBatch,
} from "./host/index.ts";
import { getNativeInputPublicationTransport } from "./host/native-input-publication-private.ts";
import {
  admitNativeInput,
  feedNativeInput as feedNativeInputOperation,
  routeNativeInput as routeNativeInputOperation,
  routeNativeInputRecords as routeNativeInputRecordsOperation,
  type NativeInputFeedState,
  type NativeInputRouteState,
  type PendingNativeInput,
} from "./native-facade-input.ts";

export interface NativeFacadeInputCallbackState {
  readonly consumeInterrupts: boolean;
  readonly inputAdmissions: NativeInputAdmission[];
  readonly lastNativeCommit: () => NativeCommitEvidence | null;
  readonly maxAdmissions: number;
  readonly orchestrator: () => NativeOrchestrator | null;
  readonly pending: () => PendingNativeInput | null;
  readonly selectionPainting: () => Promise<void> | null;
  readonly rejectPending: (error: unknown) => void;
  readonly routeBridge: () => NativeInteractionRouteBridge | null;
  readonly session: () => NativeSessionHandle | null;
  readonly setPending: (pending: PendingNativeInput | null) => void;
  readonly suppressNativeResize: ((operation: () => Promise<void>) => Promise<void>) | undefined;
  readonly disposed: () => boolean;
  readonly disposing: () => boolean;
  readonly directEvents?: DirectInputHooks;
  readonly onHandling?: () => void;
}

export interface NativeFacadeInputCallbacks {
  readonly setPointerRecordAdmission: (
    admit: ((offset: string | null | undefined) => boolean) | null,
  ) => void;
  readonly routeNativeInput: (
    batch: SemanticEventBatch,
    admissions?: readonly NativeInputAdmission[],
  ) => Promise<void>;
  readonly routeNativeInputRecords: (
    records: readonly NativeInputRecord[],
    admissions?: readonly NativeInputAdmission[],
  ) => Promise<void>;
  readonly feedNativeInput: (
    bytes: Uint8Array,
    ranges?: readonly InputArrivalRange[],
  ) => void | Promise<NodeTerminalNativeInputResult | void>;
  readonly pendingDeadlineNativeInput: () => NativeInputDeadline;
  readonly advanceNativeInput: (
    generation: string,
  ) => void | Promise<NodeTerminalNativeInputResult | void>;
  readonly eofNativeInput: () => void | Promise<NodeTerminalNativeInputResult | void>;
  readonly signalNativeInput: (
    signal: InputSignal,
  ) => void | Promise<NodeTerminalNativeInputResult | void>;
  readonly compositionNativeInput: (
    phase: InputCompositionPhase,
    preedit: string,
    cursor?: number,
  ) => void | Promise<NodeTerminalNativeInputResult | void>;
  readonly notifyNativeCommitPublished: (commit: NativeCommitEvidence | null) => void;
  readonly cancelDeferredRoutes: (error?: unknown) => void;
  readonly cancelDeferredRoutesForRootEpoch: (rootEpoch: string, error?: unknown) => void;
  readonly cancelDeferredRoutesForFailure: (error?: unknown) => void;
  readonly setRouteIdentity: (identity: object | null) => void;
  readonly hasDeferredRoutes: () => boolean;
  readonly isCurrentRoute: () => boolean;
  readonly whenRoutesIdle: () => Promise<void>;
}

export function createNativeFacadeInputCallbacks(
  state: NativeFacadeInputCallbackState,
): NativeFacadeInputCallbacks {
  let admitPointerRecord: ((offset: string | null | undefined) => boolean) | null = null;
  const arrivals = createInputArrivalLog();
  const routeNativeInput = async (
    batch: SemanticEventBatch,
    admissions?: readonly NativeInputAdmission[],
  ): Promise<void> => {
    await routeNativeInputOperation(
      nativeInputRouteState(state, admitPointerRecord, arrivals.at),
      batch,
      admissions,
    );
  };
  const routeNativeInputRecords = async (
    records: readonly NativeInputRecord[],
    admissions?: readonly NativeInputAdmission[],
  ): Promise<void> => {
    await routeNativeInputRecordsOperation(
      nativeInputRouteState(state, admitPointerRecord, arrivals.at),
      records,
      admissions,
    );
  };
  return Object.freeze({
    ...heldForPaint(state, nativeInputSessionCallbacks(state, arrivals)),
    setPointerRecordAdmission: (admit: ((offset: string | null | undefined) => boolean) | null) => {
      admitPointerRecord = admit;
    },
    routeNativeInput,
    routeNativeInputRecords,
    notifyNativeCommitPublished: (commit: NativeCommitEvidence | null) => {
      const transport = getNativeInputPublicationTransport(state.orchestrator());
      if (commit === null) {
        transport?.notifyPublished(null);
        if (transport?.cancel())
          rejectPendingInput(state, new Error("native input publication was invalidated"));
      } else transport?.notifyPublished(commit);
    },
    cancelDeferredRoutes: (error?: unknown) => cancelDeferredRoutes(state, error),
    cancelDeferredRoutesForRootEpoch: (rootEpoch: string, error?: unknown) =>
      cancelDeferredRoutes(
        state,
        error ?? new Error("native input admission root was aborted"),
        rootEpoch,
      ),
    cancelDeferredRoutesForFailure: (error?: unknown) =>
      cancelDeferredRoutes(
        state,
        error ?? new Error("native commit failed before input publication"),
      ),
    setRouteIdentity: (identity: object | null) => {
      const changed =
        getNativeInputPublicationTransport(state.orchestrator())?.setRouteIdentity(identity) ??
        false;
      if (changed)
        rejectPendingInput(state, new Error("native input route changed before publication"));
    },
    hasDeferredRoutes: () =>
      getNativeInputPublicationTransport(state.orchestrator())?.hasPending() ?? false,
    isCurrentRoute: () =>
      getNativeInputPublicationTransport(state.orchestrator())?.isCurrentRoute() ?? false,
    whenRoutesIdle: () =>
      getNativeInputPublicationTransport(state.orchestrator())?.whenIdle() ?? Promise.resolve(),
  });
}

type InputSessionCallbacks = Pick<
  NativeFacadeInputCallbacks,
  | "feedNativeInput"
  | "pendingDeadlineNativeInput"
  | "advanceNativeInput"
  | "eofNativeInput"
  | "signalNativeInput"
  | "compositionNativeInput"
>;

/**
 * Input read while a selection is painted waits for the paint, which takes the frame and the focus
 * it began with as settled. The host reads one input after another, so the order stays.
 */
function heldForPaint(
  state: NativeFacadeInputCallbackState,
  input: InputSessionCallbacks,
): InputSessionCallbacks {
  type Admitted = ReturnType<InputSessionCallbacks["feedNativeInput"]>;
  const held = (admit: () => Admitted): Admitted => {
    const painting = state.selectionPainting();
    return painting === null ? admit() : painting.then(() => held(admit));
  };
  return {
    feedNativeInput: (bytes, ranges) => held(() => input.feedNativeInput(bytes, ranges)),
    pendingDeadlineNativeInput: input.pendingDeadlineNativeInput,
    advanceNativeInput: (generation) => held(() => input.advanceNativeInput(generation)),
    eofNativeInput: () => held(input.eofNativeInput),
    signalNativeInput: (signal) => held(() => input.signalNativeInput(signal)),
    compositionNativeInput: (phase, preedit, cursor) =>
      held(() => input.compositionNativeInput(phase, preedit, cursor)),
  };
}

function nativeInputSessionCallbacks(
  state: NativeFacadeInputCallbackState,
  arrivals: InputArrivalLog,
): InputSessionCallbacks {
  return {
    feedNativeInput: (bytes, ranges) => {
      if (state.disposed() && !state.disposing())
        throw new Error("native facade bridge is disposed");
      const session = state.session();
      if (session === null)
        throw new Error("native input arrived before the native session started");
      // Recorded first: the feed can route records before it returns. A refused feed is taken back.
      const refused = arrivals.record(bytes.byteLength, ranges);
      try {
        return feedNativeInputOperation(nativeInputFeedState(state, session), bytes);
      } catch (error: unknown) {
        refused();
        throw error;
      }
    },
    pendingDeadlineNativeInput: () => {
      const session = state.session();
      if (session === null)
        throw new Error("native input deadline requested before the native session started");
      const deadline = nativeSessionOptionalInputCapabilities(session).pendingInputDeadline;
      if (deadline === undefined)
        throw new Error("native session does not expose input deadline ownership");
      return deadline.call(session);
    },
    advanceNativeInput: (generation) => {
      const session = state.session();
      if (session === null)
        throw new Error("native input advance requested before the native session started");
      const advance = nativeSessionOptionalInputCapabilities(session).advanceInput;
      if (advance === undefined)
        throw new Error("native session does not expose input deadline advance");
      return admitNativeInput(nativeInputFeedState(state, session), () =>
        advance.call(session, generation),
      );
    },
    eofNativeInput: () => {
      const session = state.session();
      if (session === null)
        throw new Error("native input arrived before the native session started");
      const eof = nativeSessionOptionalInputCapabilities(session).eof;
      if (eof === undefined) throw new Error("native session does not expose EOF input ownership");
      return admitNativeInput(nativeInputFeedState(state, session), () => eof.call(session));
    },
    signalNativeInput: (signal) => {
      const session = state.session();
      if (session === null)
        throw new Error("native input arrived before the native session started");
      const nativeSignal = nativeSessionOptionalInputCapabilities(session).signal;
      if (nativeSignal === undefined)
        throw new Error("native session does not expose signal input ownership");
      return admitNativeInput(nativeInputFeedState(state, session), () =>
        nativeSignal.call(session, signal),
      );
    },
    compositionNativeInput: (phase, preedit, cursor = 0) => {
      const session = state.session();
      if (session === null)
        throw new Error("native input arrived before the native session started");
      const composition = nativeSessionOptionalInputCapabilities(session).composition;
      if (composition === undefined)
        throw new Error("native session does not expose composition input ownership");
      return admitNativeInput(nativeInputFeedState(state, session), () =>
        composition.call(session, phase, preedit, cursor),
      );
    },
  };
}

function nativeInputRouteState(
  state: NativeFacadeInputCallbackState,
  admitPointerRecord: ((offset: string | null | undefined) => boolean) | null,
  arrivedAt: InputArrivalLog["at"],
): NativeInputRouteState {
  return {
    admitPointerRecord,
    arrivedAt,
    routeBridge: state.routeBridge(),
    pending: state.pending(),
    inputAdmissions: state.inputAdmissions,
    consumeInterrupts: state.consumeInterrupts,
    suppressNativeResize: state.suppressNativeResize,
    setPending: state.setPending,
    ...(state.directEvents === undefined ? {} : { directEvents: state.directEvents }),
    ...(state.onHandling === undefined ? {} : { onHandling: state.onHandling }),
  };
}

function cancelDeferredRoutes(
  state: NativeFacadeInputCallbackState,
  error?: unknown,
  rootEpoch?: string,
): void {
  const failure = error ?? new Error("native input publication was cancelled");
  getNativeInputPublicationTransport(state.orchestrator())?.cancel(rootEpoch, (admissions) => {
    const pending = state.pending();
    if (pending === null) return;
    if (
      rootEpoch === undefined ||
      (pending.admissionId === null
        ? pending.admissionContext?.rootEpoch === rootEpoch
        : admissions?.some(
            (admission) =>
              admission.admissionId === pending.admissionId && admission.rootEpoch === rootEpoch,
          ))
    )
      rejectPendingInput(state, failure);
  });
}

function rejectPendingInput(state: NativeFacadeInputCallbackState, error: unknown): void {
  const pending = state.pending();
  if (pending === null) return;
  pending.settled = true;
  state.rejectPending(error);
}

function nativeInputFeedState(
  state: NativeFacadeInputCallbackState,
  session: NativeSessionHandle,
): NativeInputFeedState {
  return {
    session,
    routeBridge: state.routeBridge(),
    pending: state.pending(),
    lastNativeCommit: state.lastNativeCommit(),
    inputAdmissions: state.inputAdmissions,
    maxAdmissions: state.maxAdmissions,
    setPending: state.setPending,
    rejectPending: state.rejectPending,
  };
}
