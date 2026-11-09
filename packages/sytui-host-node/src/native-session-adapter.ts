import type { InputCompositionPhase, InputParserSignal } from "./input-parser-types.ts";
import { nativeTerminalControlPromise } from "./native-terminal-control.ts";
import { nativeCommitAcknowledgement } from "./native-commit.ts";
import type {
  NativeAuthoritySnapshot,
  NativeCommitAcknowledgement,
  NativeInputDrain,
  NativeInputDeadlineMetadata,
  NativeInputFeedAcknowledgement,
  NativeMouseModeLeaseRequest,
  NativeMouseModeRestoreStatus,
  NativeResizeAcknowledgement,
  NativeHitTestReceipt,
  NativeInputCaretCandidate,
  NativeInputCaretQuery,
  NativeSemanticEvent,
  NativeSessionHandle,
  NativeTerminalObservation,
} from "./native-public-types.ts";
import type { NativeCommitContext } from "./native-context.ts";
import {
  nativeMotionCommitAcknowledgement,
  nativeMotionFrames,
  nativeMotionStart,
  nativeMotionWake,
  compactMotionStartRequest,
  type NativeMotionCommitAcknowledgement,
  type NativeMotionFrame,
  type NativeMotionStart,
  type NativeMotionStartRequest,
} from "./native-motion-session.ts";
import {
  nativeInputDrain,
  nativeInputFeedAcknowledgement,
  nativeHitTestReceipt,
} from "./native-input.ts";
import { nativeInputCaretCandidate } from "./native-input-caret.ts";
import { nativeOptionalFrameInspectionMethods } from "./native-frame-inspection-binding.ts";
import { nativeOptionalStyleInspectionMethods } from "./native-style-inspection-binding.ts";
import { nativeAuthoritySnapshot } from "./native-authority-snapshot.ts";
import { nativeVectorGraphicsEvidenceMethods } from "./native-vector-graphics-adapter.ts";
import {
  nativeOptionalPresentation,
  nativeOptionalWaitForCommit,
  type NativeRequiredSessionMethods,
  type NativeSessionReceiverGuard,
} from "./native-loaded-session.ts";
import { nativeOptionalFrameWarnings } from "./native-frame-warnings.ts";
import { nativeOptionalCompletionReceipts } from "./native-completion-receipt.ts";
import { nativeOptionalOutputMethods } from "./native-output-session.ts";
import {
  nativeOptionalFailedCommitRecovery,
  nativeOptionalFailedCommitTransaction,
  nativeOptionalOutputRecoveryTransaction,
} from "./native-recovery.ts";
import { isNativeUint8Array } from "./native-safe.ts";
import type {
  NativeBindingCandidate,
  NativeOptionalSessionMethods,
  NativeSessionConstructor,
  NativeSessionValue,
} from "./native-session-types.ts";
import { NativeGeometryAssembler } from "./native-geometry-assembler.ts";
import { nativeResizeAcknowledgement } from "./native-session-witness.ts";
import { nativeDrainEvents } from "./native-drain-events.ts";
import { nativeOptionalAppliedCommit } from "./native-applied-witness-reader.ts";
import { nativeOutputCommitCall } from "./native-cell-opacity-error.ts";
import { cloneNativeCommitContext } from "./native-recovery-snapshot.ts";
import { NativeContextDeltaTracker } from "./native-context-delta.ts";
import { nativeTerminalObservation } from "./native-terminal-observation-adapter.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

export function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function nativeInputDeadline(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeInputDeadlineMetadata {
  if (
    !isRecord(value) ||
    typeof value.pending !== "boolean" ||
    typeof value.generation !== "string" ||
    value.generation.length === 0 ||
    typeof value.origin !== "string" ||
    !/^(0|[1-9]\d*)$/u.test(value.origin) ||
    !isSafeCount(value.timeoutMs) ||
    value.timeoutMs === 0 ||
    value.timeoutMs > 0xffffffff
  ) {
    throw invalidArtifact("the artifact returned an invalid input deadline", artifactPath);
  }
  return Object.freeze({
    pending: value.pending,
    generation: value.generation,
    origin: value.origin,
    timeoutMs: value.timeoutMs,
  });
}

function nativeBytes(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Uint8Array {
  if (!isNativeUint8Array(value)) {
    throw invalidArtifact(`the artifact returned a non-byte result for ${operation}`, artifactPath);
  }
  return new Uint8Array(value);
}

function isNativeSessionConstructor(value: unknown): value is NativeSessionConstructor {
  return typeof value === "function";
}

function isNativeBindingCandidate(
  value: Readonly<Record<string, unknown>>,
): value is NativeBindingCandidate {
  return isFunction(value.create) && isNativeSessionConstructor(value.NativeSession);
}

export function bindingCandidate(value: unknown): NativeBindingCandidate | null {
  if (!isRecord(value)) return null;
  if (isNativeBindingCandidate(value)) return value;
  const defaultValue = value.default;
  if (isRecord(defaultValue) && isNativeBindingCandidate(defaultValue)) {
    return defaultValue;
  }
  return null;
}

export function assertNativeSessionValue(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): asserts value is NativeSessionValue {
  if (
    !isRecord(value) ||
    !isFunction(value.dispose) ||
    !isFunction(value.isDisposed) ||
    !isFunction(value.commit) ||
    !isFunction(value.drainEvents) ||
    !isFunction(value.pendingEvents) ||
    !isFunction(value.feedInput) ||
    !isFunction(value.drainInputEvents) ||
    !isFunction(value.pendingInputEvents) ||
    !isFunction(value.resize) ||
    !isFunction(value.drainOutput) ||
    !isFunction(value.pendingOutput) ||
    !isFunction(value.lastFrameRevision) ||
    !isFunction(value.setWakeHandler) ||
    !isFunction(value.wakeCount)
  ) {
    throw invalidArtifact(
      "the artifact returned a value without the native session methods",
      artifactPath,
    );
  }
}

export function nativeCount(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): number {
  if (!isSafeCount(value)) {
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  }
  return value;
}

function nativeRevision(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string | null {
  if (value !== null && typeof value !== "string") {
    throw invalidArtifact("the artifact returned an invalid last frame revision", artifactPath);
  }
  return value;
}

/** One tracker per native session: it knows what the session's commit-context base holds. */
const CONTEXT_DELTA_TRACKERS = new WeakMap<object, NativeContextDeltaTracker>();

function contextDeltaTracker(value: object): NativeContextDeltaTracker {
  let tracker = CONTEXT_DELTA_TRACKERS.get(value);
  if (tracker === undefined) {
    tracker = new NativeContextDeltaTracker();
    CONTEXT_DELTA_TRACKERS.set(value, tracker);
  }
  return tracker;
}

function nativeOptionalContextCommit(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "commitWithContext"> {
  const commitWithContext = value.commit_with_context ?? value.commitWithContext;
  if (!isFunction(commitWithContext)) return {};
  const tracker = contextDeltaTracker(value);
  return {
    commitWithContext: guardedNativeMethod<
      [Uint8Array, NativeCommitContext],
      NativeCommitAcknowledgement
    >(receiverGuard, (bytes, context) => {
      const snapshot = cloneNativeCommitContext(context);
      const transport = tracker.plan(snapshot);
      try {
        const acknowledgement = nativeCommitAcknowledgement(
          nativeOutputCommitCall(() =>
            commitWithContext.call(
              value,
              bytes,
              snapshot.sessionGeneration,
              snapshot.sceneRevision,
              snapshot.rootEpoch,
              snapshot.columns,
              snapshot.rows,
              transport.targetBindings,
              snapshot.frame,
              snapshot.overlays,
              snapshot.colorDepth,
              snapshot.noColor,
              snapshot.profile,
              snapshot.unicodeProfile,
              snapshot.capabilitySnapshot,
              transport.styleStates,
              snapshot.selection,
              snapshot.reducedMotion,
              snapshot.modes,
              snapshot.fullFrame,
              snapshot.recoveryOfTransaction,
              snapshot.revealFocus,
              snapshot.dark,
              snapshot.hoverCapable,
              transport.delta,
            ),
          ),
          artifactPath,
          invalidArtifact,
        );
        if (acknowledgement.accepted) tracker.admitted();
        else tracker.reset();
        return acknowledgement;
      } catch (error: unknown) {
        tracker.reset();
        throw error;
      }
    }),
  };
}

function nativeOptionalInputMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): NativeOptionalSessionMethods {
  const drainInputEventsWithProvenance =
    value.drain_input_events_with_provenance ?? value.drainInputEventsWithProvenance;
  const feedInputWithAdmission = value.feed_input_with_admission ?? value.feedInputWithAdmission;
  const { eof, signal, composition } = value;
  return {
    ...nativeOptionalContextCommit(value, artifactPath, receiverGuard, invalidArtifact),
    ...(isFunction(drainInputEventsWithProvenance)
      ? {
          drainInputEventsWithProvenance: guardedNativeMethod<[number], NativeInputDrain>(
            receiverGuard,
            (maximum) =>
              nativeInputDrain(
                drainInputEventsWithProvenance.call(value, maximum),
                artifactPath,
                invalidArtifact,
              ),
          ),
        }
      : {}),
    ...(isFunction(feedInputWithAdmission)
      ? {
          feedInputWithAdmission: guardedNativeMethod<[Uint8Array], NativeInputFeedAcknowledgement>(
            receiverGuard,
            (bytes) =>
              nativeInputFeedAcknowledgement(
                feedInputWithAdmission.call(value, bytes),
                artifactPath,
                invalidArtifact,
              ),
          ),
        }
      : {}),
    ...nativeOptionalInputDeadlineMethods(
      value.pending_input_deadline ?? value.pendingInputDeadline,
      value.advance_input ?? value.advanceInput,
      value,
      artifactPath,
      receiverGuard,
      invalidArtifact,
    ),
    ...(isFunction(eof)
      ? {
          eof: guardedNativeMethod<[], NativeInputFeedAcknowledgement>(receiverGuard, () =>
            nativeInputFeedAcknowledgement(eof.call(value), artifactPath, invalidArtifact),
          ),
        }
      : {}),
    ...(isFunction(signal)
      ? {
          signal: guardedNativeMethod<[InputParserSignal], NativeInputFeedAcknowledgement>(
            receiverGuard,
            (signalName) =>
              nativeInputFeedAcknowledgement(
                signal.call(value, signalName),
                artifactPath,
                invalidArtifact,
              ),
          ),
        }
      : {}),
    ...(isFunction(composition)
      ? {
          composition: guardedNativeMethod<
            [InputCompositionPhase, string, number],
            NativeInputFeedAcknowledgement
          >(receiverGuard, (phase, preedit, cursor) =>
            nativeInputFeedAcknowledgement(
              composition.call(value, phase, preedit, cursor),
              artifactPath,
              invalidArtifact,
            ),
          ),
        }
      : {}),
    ...nativeOptionalHitTestMethod(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalMotionMethods(value, artifactPath, receiverGuard, invalidArtifact),
  };
}

function nativeOptionalHitTestMethod(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "hitTest"> {
  const hitTest = value.hit_test ?? value.hitTest;
  if (!isFunction(hitTest)) return {};
  return {
    hitTest: guardedNativeMethod<
      [number, number, string | null | undefined],
      NativeHitTestReceipt | null
    >(receiverGuard, (column, row, pointerId) =>
      nativeHitTestReceipt(
        hitTest.call(value, column, row, pointerId),
        artifactPath,
        invalidArtifact,
      ),
    ),
  };
}

function nativeOptionalInputCaretMethod(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "inputCaretAt"> {
  const inputCaretAt = value.input_caret_at ?? value.inputCaretAt;
  if (!isFunction(inputCaretAt)) return {};
  return {
    inputCaretAt: guardedNativeMethod<[NativeInputCaretQuery], NativeInputCaretCandidate | null>(
      receiverGuard,
      (query) =>
        nativeInputCaretCandidate(
          inputCaretAt.call(value, nativeInputCaretQueryForArtifact(query)),
          artifactPath,
          invalidArtifact,
        ),
    ),
  };
}

function nativeInputCaretQueryForArtifact(
  query: NativeInputCaretQuery,
): Readonly<Record<string, unknown>> {
  const hitTest: Record<string, unknown> = { ...query.hitTest };
  // The native Option<String> input uses omission for None; public receipts normalize it to null.
  if (hitTest.admissionId === null) delete hitTest.admissionId;
  return Object.freeze({ ...query, hitTest: Object.freeze(hitTest) });
}

function nativeOptionalMotionMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<
  NativeSessionHandle,
  | "startMotion"
  | "pollMotion"
  | "nextMotionWake"
  | "motionWakeDelayMicros"
  | "pendingMotion"
  | "commitMotionFrame"
  | "cancelMotion"
> {
  const start = value.start_motion ?? value.startMotion;
  const poll = value.poll_motion ?? value.pollMotion;
  const nextWake = value.next_motion_wake ?? value.nextMotionWake;
  const wakeDelay = value.motion_wake_delay_micros ?? value.motionWakeDelayMicros;
  const pending = value.pending_motion ?? value.pendingMotion;
  const commit = value.commit_motion_frame ?? value.commitMotionFrame;
  const cancel = value.cancel_motion ?? value.cancelMotion;
  return {
    ...(isFunction(start)
      ? {
          startMotion: guardedNativeMethod<[NativeMotionStartRequest], NativeMotionStart | null>(
            receiverGuard,
            (request) =>
              nativeMotionStart(
                start.call(value, compactMotionStartRequest(request)),
                artifactPath,
                invalidArtifact,
              ),
          ),
        }
      : {}),
    ...(isFunction(poll)
      ? {
          pollMotion: guardedNativeMethod<[number], readonly NativeMotionFrame[]>(
            receiverGuard,
            (maximum) =>
              nativeMotionFrames(poll.call(value, maximum), artifactPath, invalidArtifact),
          ),
        }
      : {}),
    ...(isFunction(nextWake)
      ? {
          nextMotionWake: guardedNativeMethod<[], string | null>(receiverGuard, () =>
            nativeMotionWake(nextWake.call(value), artifactPath, invalidArtifact),
          ),
        }
      : {}),
    ...(isFunction(wakeDelay)
      ? {
          motionWakeDelayMicros: guardedNativeMethod<[], string | null>(receiverGuard, () =>
            nativeMotionWake(wakeDelay.call(value), artifactPath, invalidArtifact),
          ),
        }
      : {}),
    ...(isFunction(pending)
      ? {
          pendingMotion: guardedNativeMethod<[], number>(receiverGuard, () =>
            nativeMotionCount(pending.call(value), artifactPath, invalidArtifact),
          ),
        }
      : {}),
    ...(isFunction(commit)
      ? {
          commitMotionFrame: guardedNativeMethod<
            [string, string, string, string, boolean],
            NativeMotionCommitAcknowledgement
          >(receiverGuard, (identity, generation, sequence, transaction, accepted) =>
            nativeMotionCommitAcknowledgement(
              commit.call(value, identity, generation, sequence, transaction, accepted),
              artifactPath,
              invalidArtifact,
            ),
          ),
        }
      : {}),
    ...(isFunction(cancel)
      ? {
          cancelMotion: guardedNativeMethod<[string, string], boolean>(
            receiverGuard,
            (identity, generation) => {
              const result: unknown = cancel.call(value, identity, generation);
              if (typeof result !== "boolean") {
                throw invalidArtifact(
                  "the artifact returned an invalid motion cancellation result",
                  artifactPath,
                );
              }
              return result;
            },
          ),
        }
      : {}),
  };
}

function nativeMotionCount(
  candidate: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): number {
  if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate < 0) {
    throw invalidArtifact("the artifact returned an invalid pending motion count", artifactPath);
  }
  return candidate;
}

function nativeOptionalInputDeadlineMethods(
  pendingInputDeadline: unknown,
  advanceInput: unknown,
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "pendingInputDeadline" | "advanceInput"> {
  return {
    ...(isFunction(pendingInputDeadline)
      ? {
          pendingInputDeadline: guardedNativeMethod<[], NativeInputDeadlineMetadata>(
            receiverGuard,
            () =>
              nativeInputDeadline(pendingInputDeadline.call(value), artifactPath, invalidArtifact),
          ),
        }
      : {}),
    ...(isFunction(advanceInput)
      ? {
          advanceInput: guardedNativeMethod<[string], NativeInputFeedAcknowledgement>(
            receiverGuard,
            (generation) =>
              nativeInputFeedAcknowledgement(
                advanceInput.call(value, generation),
                artifactPath,
                invalidArtifact,
              ),
          ),
        }
      : {}),
  };
}

export function nativeOptionalSessionMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): NativeOptionalSessionMethods {
  const lastAppliedCommit = value.last_applied_commit ?? value.lastAppliedCommit;
  const snapshot = value.snapshot;
  const terminalObservation = value.terminal_observation ?? value.terminalObservation;
  const pendingReadyEvents = value.pending_ready_events ?? value.pendingReadyEvents;
  const pendingReadyInputEvents = value.pending_ready_input_events ?? value.pendingReadyInputEvents;
  const setMouseModeLease = value.set_mouse_mode_lease ?? value.setMouseModeLease;
  const writeClipboardText = value.write_clipboard_text ?? value.writeClipboardText;
  const mouseModeRestoreStatus = value.mouse_mode_restore_status ?? value.mouseModeRestoreStatus;
  return {
    ...nativeOptionalFailedCommitMethods(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalOutputRecoveryTransaction(value, artifactPath, invalidArtifact, receiverGuard),
    ...(isFunction(pendingReadyEvents)
      ? {
          pendingReadyEvents: guardedNativeMethod<[], number>(receiverGuard, () =>
            nativeCount(
              pendingReadyEvents.call(value),
              "ready event count",
              artifactPath,
              invalidArtifact,
            ),
          ),
        }
      : {}),
    ...(isFunction(pendingReadyInputEvents)
      ? {
          pendingReadyInputEvents: guardedNativeMethod<[], number>(receiverGuard, () =>
            nativeCount(
              pendingReadyInputEvents.call(value),
              "ready input count",
              artifactPath,
              invalidArtifact,
            ),
          ),
        }
      : {}),
    ...nativeOptionalInputMethods(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalInputCaretMethod(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalStyleInspectionMethods(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalFrameInspectionMethods(value, artifactPath, receiverGuard, invalidArtifact),
    ...(isFunction(setMouseModeLease)
      ? {
          setMouseModeLease: guardedNativeMethod<[NativeMouseModeLeaseRequest], Promise<void>>(
            receiverGuard,
            (request) =>
              nativeTerminalControlPromise(
                setMouseModeLease.call(value, request.operation),
                "mouse mode lease",
                artifactPath,
                invalidArtifact,
              ),
          ),
        }
      : {}),
    ...(isFunction(writeClipboardText)
      ? {
          writeClipboardText: guardedNativeMethod<[string], Promise<void>>(receiverGuard, (text) =>
            nativeTerminalControlPromise(
              writeClipboardText.call(value, text),
              "clipboard write",
              artifactPath,
              invalidArtifact,
            ),
          ),
        }
      : {}),
    ...(isFunction(mouseModeRestoreStatus)
      ? {
          mouseModeRestoreStatus: guardedNativeMethod<[], NativeMouseModeRestoreStatus>(
            receiverGuard,
            () =>
              nativeMouseModeRestoreStatus(
                mouseModeRestoreStatus.call(value),
                artifactPath,
                invalidArtifact,
              ),
          ),
        }
      : {}),
    ...nativeOptionalFrameWarnings(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalCompletionReceipts(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalWaitForCommit(value, artifactPath, invalidArtifact, receiverGuard),
    ...nativeOptionalPresentation(value, artifactPath, invalidArtifact, receiverGuard),
    ...nativeOptionalAppliedCommit(
      lastAppliedCommit,
      value,
      artifactPath,
      receiverGuard,
      invalidArtifact,
    ),
    ...(isFunction(terminalObservation)
      ? {
          terminalObservation: guardedNativeMethod<[], NativeTerminalObservation | null>(
            receiverGuard,
            () =>
              nativeTerminalObservation(
                terminalObservation.call(value),
                artifactPath,
                invalidArtifact,
              ),
          ),
        }
      : {}),
    ...nativeVectorGraphicsEvidenceMethods(value, artifactPath, receiverGuard, invalidArtifact),
    ...(isFunction(snapshot)
      ? {
          snapshot: guardedNativeMethod<[], NativeAuthoritySnapshot | null>(receiverGuard, () =>
            nativeAuthoritySnapshot(snapshot.call(value), artifactPath, invalidArtifact),
          ),
        }
      : {}),
    ...nativeOptionalOutputMethods(value, artifactPath, invalidArtifact, receiverGuard),
  };
}

function nativeMouseModeRestoreStatus(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeMouseModeRestoreStatus {
  if (value === "ConfirmedRestored" || value === "Unknown") return value;
  throw invalidArtifact("the artifact returned an invalid mouse mode restore status", artifactPath);
}

function nativeOptionalFailedCommitMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "failedCommitTransaction" | "failedCommitRequiresRecovery"> {
  const failedCommitTransaction = nativeOptionalFailedCommitTransaction(
    value,
    artifactPath,
    invalidArtifact,
  ).failedCommitTransaction;
  const failedCommitRequiresRecovery = nativeOptionalFailedCommitRecovery(
    value,
    artifactPath,
    invalidArtifact,
  ).failedCommitRequiresRecovery;
  return {
    ...(failedCommitTransaction === undefined
      ? {}
      : {
          failedCommitTransaction: guardedNativeMethod<[], string | null>(receiverGuard, () =>
            failedCommitTransaction(),
          ),
        }),
    ...(failedCommitRequiresRecovery === undefined
      ? {}
      : {
          failedCommitRequiresRecovery: guardedNativeMethod<[], boolean>(receiverGuard, () =>
            failedCommitRequiresRecovery(),
          ),
        }),
  };
}

function guardedNativeMethod<Arguments extends readonly unknown[], Result>(
  receiverGuard: NativeSessionReceiverGuard,
  operation: (...args: Arguments) => Result,
): (this: unknown, ...args: Arguments) => Result {
  return function (this: unknown, ...args: Arguments): Result {
    receiverGuard(this);
    return operation(...args);
  };
}

export function nativeRequiredSessionMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  state: {
    disposed: boolean;
    disposing: boolean;
    wakeHandler: (() => void) | null;
  },
  invalidArtifact: NativeArtifactFailure,
): NativeRequiredSessionMethods {
  const dispose = value.dispose;
  const isDisposed = value.isDisposed;
  const commit = value.commit;
  const drainEvents = value.drainEvents;
  const pendingEvents = value.pendingEvents;
  const feedInput = value.feedInput;
  const drainInputEvents = value.drainInputEvents;
  const pendingInputEvents = value.pendingInputEvents;
  const resize = value.resize;
  const drainOutput = value.drainOutput;
  const pendingOutput = value.pendingOutput;
  const lastFrameRevision = value.lastFrameRevision;
  const resetHost = value.reset_host_geometry ?? value.resetHostGeometry;
  const resetHostGeometry = isFunction(resetHost) ? resetHost : undefined;
  const geometry = new NativeGeometryAssembler();
  const disposeSession = (): void => {
    if (state.disposed || state.disposing) return;
    state.disposing = true;
    try {
      dispose.call(value);
      state.disposed = true;
    } finally {
      state.disposing = false;
    }
  };
  return {
    dispose: guardedNativeMethod<[], void>(receiverGuard, disposeSession),
    close: guardedNativeMethod<[], void>(receiverGuard, disposeSession),
    isDisposed: guardedNativeMethod<[], boolean>(receiverGuard, () => {
      const result: unknown = isDisposed.call(value);
      if (typeof result !== "boolean") {
        throw invalidArtifact("the artifact returned a non-boolean disposal state", artifactPath);
      }
      if (result) state.disposed = true;
      return result;
    }),
    commit: guardedNativeMethod<[Uint8Array], NativeCommitAcknowledgement>(
      receiverGuard,
      (bytes) => {
        // A context-free commit replaces native's commit-context base.
        contextDeltaTracker(value).reset();
        return nativeCommitAcknowledgement(
          nativeOutputCommitCall(() => commit.call(value, bytes)),
          artifactPath,
          invalidArtifact,
        );
      },
    ),
    drainEvents: guardedNativeMethod<[number], readonly NativeSemanticEvent[]>(
      receiverGuard,
      (maximum) =>
        nativeDrainEvents(
          value,
          () => drainEvents.call(value, maximum),
          artifactPath,
          invalidArtifact,
          geometry,
          resetHostGeometry,
        ),
    ),
    pendingEvents: guardedNativeMethod<[], number>(receiverGuard, () =>
      nativeCount(pendingEvents.call(value), "pending event count", artifactPath, invalidArtifact),
    ),
    feedInput: guardedNativeMethod<[Uint8Array], number>(receiverGuard, (bytes) => {
      const result: unknown = feedInput.call(value, bytes);
      if (!isSafeCount(result)) {
        throw invalidArtifact(
          "the artifact returned an invalid admitted input count",
          artifactPath,
        );
      }
      return result;
    }),
    drainInputEvents: guardedNativeMethod<[number], Uint8Array>(receiverGuard, (maximum) =>
      nativeBytes(
        drainInputEvents.call(value, maximum),
        "input event drain",
        artifactPath,
        invalidArtifact,
      ),
    ),
    pendingInputEvents: guardedNativeMethod<[], number>(receiverGuard, () =>
      nativeCount(
        pendingInputEvents.call(value),
        "pending input count",
        artifactPath,
        invalidArtifact,
      ),
    ),
    resize: guardedNativeMethod<[number, number], NativeResizeAcknowledgement>(
      receiverGuard,
      (columns, rows) =>
        nativeResizeAcknowledgement(
          resize.call(value, columns, rows),
          artifactPath,
          invalidArtifact,
        ),
    ),
    drainOutput: guardedNativeMethod<[number], Uint8Array>(receiverGuard, (maximum) =>
      nativeBytes(
        drainOutput.call(value, maximum),
        "terminal output drain",
        artifactPath,
        invalidArtifact,
      ),
    ),
    pendingOutput: guardedNativeMethod<[], number>(receiverGuard, () =>
      nativeCount(pendingOutput.call(value), "pending output count", artifactPath, invalidArtifact),
    ),
    lastFrameRevision: guardedNativeMethod<[], string | null>(receiverGuard, () =>
      nativeRevision(lastFrameRevision.call(value), artifactPath, invalidArtifact),
    ),
  };
}
