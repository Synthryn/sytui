import {
  type InputCompositionPhase,
  type InputParserSignal,
  type NativeCommitEvidence,
  type NativeInputAdmission,
  type NativeInputDeadline,
  type NativeInputRecord,
  type NativeInteractionRouteBridge,
  type NativeSessionHandle,
  type NodeTerminalNativeInputResult,
  type SemanticEventBatch,
  nativeSessionOptionalInputCapabilities,
} from "@sytui/host-node";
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
  readonly pending: () => PendingNativeInput | null;
  readonly rejectPending: (error: unknown) => void;
  readonly routeBridge: () => NativeInteractionRouteBridge | null;
  readonly session: () => NativeSessionHandle | null;
  readonly setPending: (pending: PendingNativeInput | null) => void;
  readonly suppressNativeResize: ((operation: () => Promise<void>) => Promise<void>) | undefined;
  readonly disposed: () => boolean;
  readonly disposing: () => boolean;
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
  readonly feedNativeInput: (bytes: Uint8Array) => void | Promise<NodeTerminalNativeInputResult>;
  readonly pendingDeadlineNativeInput: () => NativeInputDeadline;
  readonly advanceNativeInput: (
    generation: string,
  ) => void | Promise<NodeTerminalNativeInputResult>;
  readonly eofNativeInput: () => void | Promise<NodeTerminalNativeInputResult>;
  readonly signalNativeInput: (
    signal: InputParserSignal,
  ) => void | Promise<NodeTerminalNativeInputResult>;
  readonly compositionNativeInput: (
    phase: InputCompositionPhase,
    preedit: string,
    cursor?: number,
  ) => void | Promise<NodeTerminalNativeInputResult>;
}

export function createNativeFacadeInputCallbacks(
  state: NativeFacadeInputCallbackState,
): NativeFacadeInputCallbacks {
  let admitPointerRecord: ((offset: string | null | undefined) => boolean) | null = null;
  const routeNativeInput = async (
    batch: SemanticEventBatch,
    admissions?: readonly NativeInputAdmission[],
  ): Promise<void> => {
    await routeNativeInputOperation(
      nativeInputRouteState(state, admitPointerRecord),
      batch,
      admissions,
    );
  };
  const routeNativeInputRecords = async (
    records: readonly NativeInputRecord[],
    admissions?: readonly NativeInputAdmission[],
  ): Promise<void> => {
    await routeNativeInputRecordsOperation(
      nativeInputRouteState(state, admitPointerRecord),
      records,
      admissions,
    );
  };
  const feedNativeInput = (bytes: Uint8Array): void | Promise<NodeTerminalNativeInputResult> => {
    if (state.disposed() && !state.disposing()) {
      throw new Error("native facade bridge is disposed");
    }
    const session = state.session();
    if (session === null) throw new Error("native input arrived before the native session started");
    return feedNativeInputOperation(nativeInputFeedState(state, session), bytes);
  };
  const pendingDeadlineNativeInput = (): NativeInputDeadline => {
    const session = state.session();
    if (session === null)
      throw new Error("native input deadline requested before the native session started");
    const pendingDeadline = nativeSessionOptionalInputCapabilities(session).pendingInputDeadline;
    if (pendingDeadline === undefined) {
      throw new Error("native session does not expose input deadline ownership");
    }
    return pendingDeadline.call(session);
  };
  const advanceNativeInput = (
    generation: string,
  ): void | Promise<NodeTerminalNativeInputResult> => {
    const session = state.session();
    if (session === null)
      throw new Error("native input advance requested before the native session started");
    const advance = nativeSessionOptionalInputCapabilities(session).advanceInput;
    if (advance === undefined)
      throw new Error("native session does not expose input deadline advance");
    return admitNativeInput(nativeInputFeedState(state, session), () =>
      advance.call(session, generation),
    );
  };
  const eofNativeInput = (): void | Promise<NodeTerminalNativeInputResult> => {
    const session = state.session();
    if (session === null) throw new Error("native input arrived before the native session started");
    const eof = nativeSessionOptionalInputCapabilities(session).eof;
    if (eof === undefined) throw new Error("native session does not expose EOF input ownership");
    return admitNativeInput(nativeInputFeedState(state, session), () => eof.call(session));
  };
  const signalNativeInput = (
    signal: InputParserSignal,
  ): void | Promise<NodeTerminalNativeInputResult> => {
    const session = state.session();
    if (session === null) throw new Error("native input arrived before the native session started");
    const nativeSignal = nativeSessionOptionalInputCapabilities(session).signal;
    if (nativeSignal === undefined)
      throw new Error("native session does not expose signal input ownership");
    return admitNativeInput(nativeInputFeedState(state, session), () =>
      nativeSignal.call(session, signal),
    );
  };
  const compositionNativeInput = (
    phase: InputCompositionPhase,
    preedit: string,
    cursor = 0,
  ): void | Promise<NodeTerminalNativeInputResult> => {
    const session = state.session();
    if (session === null) throw new Error("native input arrived before the native session started");
    const composition = nativeSessionOptionalInputCapabilities(session).composition;
    if (composition === undefined)
      throw new Error("native session does not expose composition input ownership");
    return admitNativeInput(nativeInputFeedState(state, session), () =>
      composition.call(session, phase, preedit, cursor),
    );
  };
  return Object.freeze({
    setPointerRecordAdmission: (admit: ((offset: string | null | undefined) => boolean) | null) => {
      admitPointerRecord = admit;
    },
    routeNativeInput,
    routeNativeInputRecords,
    feedNativeInput,
    pendingDeadlineNativeInput,
    advanceNativeInput,
    eofNativeInput,
    signalNativeInput,
    compositionNativeInput,
  });
}

function nativeInputRouteState(
  state: NativeFacadeInputCallbackState,
  admitPointerRecord: ((offset: string | null | undefined) => boolean) | null,
): NativeInputRouteState {
  return {
    admitPointerRecord,
    routeBridge: state.routeBridge(),
    pending: state.pending(),
    inputAdmissions: state.inputAdmissions,
    consumeInterrupts: state.consumeInterrupts,
    suppressNativeResize: state.suppressNativeResize,
    setPending: state.setPending,
  };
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
