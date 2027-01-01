import { forgetNativeWorker } from "./native-backpressure.ts";
import { nativeCommitAcknowledgement } from "./native-commit.ts";
import { nativeOutputCommitCall } from "./native-cell-opacity-error.ts";
import { nativeDrainEvents } from "./native-drain-events.ts";
import { NativeGeometryAssembler } from "./native-geometry-assembler.ts";
import type {
  NativeRequiredSessionMethods,
  NativeSessionReceiverGuard,
} from "./native-loaded-session.ts";
import type {
  NativeCommitAcknowledgement,
  NativeResizeAcknowledgement,
  NativeSemanticEvent,
} from "./native-public-types.ts";
import {
  contextDeltaTracker,
  guardedNativeMethod,
  nativeBytes,
  nativeCount,
  nativeRevision,
  type NativeArtifactFailure,
} from "./native-session-adapter.ts";
import type { NativeSessionValue } from "./native-session-types.ts";
import { nativeResizeAcknowledgement } from "./native-session-witness.ts";
import { isSafeCount, isFunction } from "../runtime/guards.ts";

type NativeRequiredIoMethods = Pick<
  NativeRequiredSessionMethods,
  | "feedInput"
  | "drainInputEvents"
  | "pendingInputEvents"
  | "resize"
  | "drainOutput"
  | "pendingOutput"
  | "lastFrameRevision"
>;

function nativeRequiredIoMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): NativeRequiredIoMethods {
  const { feedInput, drainInputEvents, pendingInputEvents, resize } = value;
  const { drainOutput, pendingOutput, lastFrameRevision } = value;
  return {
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
  const { dispose, isDisposed, commit, drainEvents, pendingEvents } = value;
  const resetHost = value.resetHostGeometry;
  const resetHostGeometry = isFunction(resetHost) ? resetHost : undefined;
  const geometry = new NativeGeometryAssembler();
  const disposeSession = (): void => {
    if (state.disposed || state.disposing) return;
    state.disposing = true;
    try {
      dispose.call(value);
      state.disposed = true;
      forgetNativeWorker(value);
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
    ...nativeRequiredIoMethods(value, artifactPath, receiverGuard, invalidArtifact),
  };
}
