import type { InputCompositionPhase, InputSignal } from "./input-types.ts";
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
  NativeHitTestReceipt,
  NativeInputCaretCandidate,
  NativeInputCaretQuery,
  NativeInputTarget,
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
import { nativeOptionalComputedStyleMethod } from "./native-computed-style.ts";
import { nativeOptionalStyleInspectionMethods } from "./native-style-inspection-binding.ts";
import { nativeAuthoritySnapshot } from "./native-authority-snapshot.ts";
import { nativeVectorGraphicsEvidenceMethods } from "./native-vector-graphics-adapter.ts";
import {
  nativeOptionalPresentation,
  nativeOptionalWaitForCommit,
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
import { isNativeUint8Array } from "../runtime/native-safe.ts";
import type {
  NativeBindingCandidate,
  NativeOptionalSessionMethods,
  NativeSessionConstructor,
  NativeSessionValue,
} from "./native-session-types.ts";
import { nativeOptionalAppliedCommit } from "./native-applied-witness-reader.ts";
import { nativeOutputCommitCall } from "./native-cell-opacity-error.ts";
import { cloneNativeCommitContext } from "./native-recovery-snapshot.ts";
import { NativeContextDeltaTracker } from "./native-context-delta.ts";
import { nativeTerminalObservation } from "./native-terminal-observation-adapter.ts";
import { isRecord, isSafeCount, isFunction, isStringArray } from "../runtime/guards.ts";

export type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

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

export function nativeBytes(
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

export function nativeRevision(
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

export function contextDeltaTracker(value: object): NativeContextDeltaTracker {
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
  const commitWithContext = value.commitWithContext;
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
              snapshot.scroll,
              snapshot.dark,
              snapshot.hoverCapable,
              transport.delta,
              snapshot.contrast,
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
  const drainInputEventsWithProvenance = value.drainInputEventsWithProvenance;
  const feedInputWithAdmission = value.feedInputWithAdmission;
  const { eof, signal, composition } = value;
  return {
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
    ...nativeOptionalInputDeadlineMethods(value, artifactPath, receiverGuard, invalidArtifact),
    ...(isFunction(eof)
      ? {
          eof: guardedNativeMethod<[], NativeInputFeedAcknowledgement>(receiverGuard, () =>
            nativeInputFeedAcknowledgement(eof.call(value), artifactPath, invalidArtifact),
          ),
        }
      : {}),
    ...(isFunction(signal)
      ? {
          signal: guardedNativeMethod<[InputSignal], NativeInputFeedAcknowledgement>(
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
  };
}

function nativeOptionalHitTestMethod(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "hitTest"> {
  const hitTest = value.hitTest;
  if (!isFunction(hitTest)) return {};
  return {
    hitTest: guardedNativeMethod<
      [number, number, string | null | undefined, number | undefined, number | undefined],
      NativeHitTestReceipt | null
    >(receiverGuard, (column, row, pointerId, offsetColumn, offsetRow) =>
      nativeHitTestReceipt(
        hitTest.call(value, column, row, pointerId, offsetColumn, offsetRow),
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
  const inputCaretAt = value.inputCaretAt;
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

function nativeOptionalPaintDetachedMethod(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "paintDetached"> {
  const paintDetached = value.paintDetached;
  if (!isFunction(paintDetached)) return {};
  return {
    paintDetached: guardedNativeMethod<[NativeInputTarget, number], readonly string[]>(
      receiverGuard,
      (node, columns) => {
        const rows: unknown = paintDetached.call(value, node, columns);
        if (!isStringArray(rows)) {
          throw invalidArtifact("native detached paint must return strings", artifactPath);
        }
        return Object.freeze([...rows]);
      },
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
  | "motionWakeHeld"
  | "pendingMotion"
  | "commitMotionFrame"
  | "cancelMotion"
  | "testAdvanceMotionClock"
> {
  const start = value.startMotion;
  const poll = value.pollMotion;
  const nextWake = value.nextMotionWake;
  const wakeDelay = value.motionWakeDelayMicros;
  const wakeHeld = value.motionWakeHeld;
  const pending = value.pendingMotion;
  const commit = value.commitMotionFrame;
  const cancel = value.cancelMotion;
  const advanceClock = value.testAdvanceMotionClock;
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
    ...(isFunction(wakeHeld)
      ? {
          motionWakeHeld: guardedNativeMethod<[], boolean>(
            receiverGuard,
            () => wakeHeld.call(value) === true,
          ),
        }
      : {}),
    ...(isFunction(pending)
      ? {
          pendingMotion: guardedNativeMethod<[], number>(receiverGuard, () =>
            nativeCount(pending.call(value), "pending motion count", artifactPath, invalidArtifact),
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
    ...(isFunction(advanceClock)
      ? {
          testAdvanceMotionClock: guardedNativeMethod<[number], void>(receiverGuard, (millis) => {
            advanceClock.call(value, millis);
          }),
        }
      : {}),
  };
}

function nativeOptionalInputDeadlineMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "pendingInputDeadline" | "advanceInput"> {
  const { pendingInputDeadline, advanceInput } = value;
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
  const lastAppliedCommit = value.lastAppliedCommit;
  const snapshot = value.snapshot;
  const terminalObservation = value.terminalObservation;
  const pendingReadyEvents = value.pendingReadyEvents;
  const pendingReadyInputEvents = value.pendingReadyInputEvents;
  const setMouseModeLease = value.setMouseModeLease;
  const mouseModeRestoreStatus = value.mouseModeRestoreStatus;
  return {
    ...nativeOptionalFailedCommitTransaction(value, artifactPath, invalidArtifact, receiverGuard),
    ...nativeOptionalFailedCommitRecovery(value, artifactPath, invalidArtifact, receiverGuard),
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
    ...nativeOptionalContextCommit(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalInputMethods(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalHitTestMethod(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalMotionMethods(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalInputCaretMethod(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalPaintDetachedMethod(value, artifactPath, receiverGuard, invalidArtifact),
    ...nativeOptionalSplitFooterMethods(value, artifactPath, invalidArtifact, receiverGuard),
    ...nativeOptionalComputedStyleMethod(value, artifactPath, receiverGuard, invalidArtifact),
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
    ...nativeOptionalTerminalSequence(value, artifactPath, invalidArtifact, receiverGuard),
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

function nativeOptionalTerminalSequence(
  value: NativeSessionValue,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
  receiverGuard: NativeSessionReceiverGuard,
): Pick<NativeSessionHandle, "writeTerminalSequence"> {
  const writeTerminalSequence = value.writeTerminalSequence;
  if (!isFunction(writeTerminalSequence)) return {};
  return {
    writeTerminalSequence: guardedNativeMethod<[Uint8Array], Promise<void>>(
      receiverGuard,
      (sequence) =>
        nativeTerminalControlPromise(
          writeTerminalSequence.call(value, sequence),
          "terminal sequence write",
          artifactPath,
          invalidArtifact,
        ),
    ),
  };
}

function nativeOptionalSplitFooterMethods(
  value: NativeSessionValue,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
  receiverGuard: NativeSessionReceiverGuard,
): Pick<
  NativeSessionHandle,
  | "setFooterRows"
  | "writeAbove"
  | "wroteAbove"
  | "endFooterAnswers"
  | "rewriteAbove"
  | "clearScrollback"
  | "suspendTerminal"
  | "resumeTerminal"
  | "replayTerminalModes"
> {
  const { setFooterRows, writeAbove, clearScrollback, suspendTerminal, resumeTerminal } = value;
  const { wroteAbove, endFooterAnswers, rewriteAbove, replayTerminalModes } = value;
  const completion = (result: unknown, operation: string): Promise<void> =>
    nativeTerminalControlPromise(result, operation, artifactPath, invalidArtifact);
  return {
    ...(isFunction(setFooterRows)
      ? {
          setFooterRows: guardedNativeMethod<[number], Promise<void>>(receiverGuard, (rows) =>
            completion(setFooterRows.call(value, rows), "footer resize"),
          ),
        }
      : {}),
    ...(isFunction(writeAbove)
      ? {
          writeAbove: guardedNativeMethod<
            [readonly string[], number?, number?, string?],
            Promise<void>
          >(receiverGuard, (rows, ticket, footerRows, transaction) =>
            completion(
              writeAbove.call(value, [...rows], ticket, footerRows, transaction),
              "scrollback write",
            ),
          ),
        }
      : {}),
    ...(isFunction(wroteAbove)
      ? {
          wroteAbove: guardedNativeMethod<[number], boolean>(
            receiverGuard,
            (ticket) => wroteAbove.call(value, ticket) === true,
          ),
        }
      : {}),
    ...(isFunction(endFooterAnswers)
      ? {
          endFooterAnswers: guardedNativeMethod<[], void>(receiverGuard, () => {
            endFooterAnswers.call(value);
          }),
        }
      : {}),
    ...(isFunction(rewriteAbove)
      ? {
          rewriteAbove: guardedNativeMethod<
            [readonly string[] | null, readonly string[], number],
            Promise<void>
          >(receiverGuard, (replaced, rows, kept) =>
            completion(
              rewriteAbove.call(value, replaced === null ? null : [...replaced], [...rows], kept),
              "scrollback rewrite",
            ),
          ),
        }
      : {}),
    ...(isFunction(clearScrollback)
      ? {
          clearScrollback: guardedNativeMethod<[], Promise<void>>(receiverGuard, () =>
            completion(clearScrollback.call(value), "scrollback clear"),
          ),
        }
      : {}),
    ...(isFunction(suspendTerminal)
      ? {
          suspendTerminal: guardedNativeMethod<[], void>(receiverGuard, () => {
            suspendTerminal.call(value);
          }),
        }
      : {}),
    ...(isFunction(resumeTerminal)
      ? {
          resumeTerminal: guardedNativeMethod<[], void>(receiverGuard, () => {
            resumeTerminal.call(value);
          }),
        }
      : {}),
    ...(isFunction(replayTerminalModes)
      ? {
          replayTerminalModes: guardedNativeMethod<[boolean], Promise<void>>(
            receiverGuard,
            (resized) =>
              completion(replayTerminalModes.call(value, resized), "terminal mode replay"),
          ),
        }
      : {}),
  };
}

export function guardedNativeMethod<Arguments extends readonly unknown[], Result>(
  receiverGuard: NativeSessionReceiverGuard,
  operation: (...args: Arguments) => Result,
): (this: unknown, ...args: Arguments) => Result {
  return function (this: unknown, ...args: Arguments): Result {
    receiverGuard(this);
    return operation(...args);
  };
}
