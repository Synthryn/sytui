import type { InputCompositionPhase, InputSignal } from "./input-types.ts";
import { carryAppliedWitness } from "./native-applied-witness-reader.ts";
import { installNativeLoadedComputedStyleMethod } from "./native-computed-style.ts";
import type { NativeCommitContext } from "./native-context.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
export type NativeSessionReceiverGuard = (receiver: unknown) => void;
export type NativeRequiredSessionMethods = Pick<
  NativeSessionHandle,
  | "dispose"
  | "close"
  | "isDisposed"
  | "commit"
  | "drainEvents"
  | "pendingEvents"
  | "feedInput"
  | "drainInputEvents"
  | "pendingInputEvents"
  | "resize"
  | "drainOutput"
  | "pendingOutput"
  | "lastFrameRevision"
>;

const defineProperty = Object.defineProperty;

export function nativeOptionalWaitForCommit(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
  receiverGuard: NativeSessionReceiverGuard,
): Pick<NativeSessionHandle, "waitForCommit"> {
  const waitForCommit = value.waitForCommit;
  if (typeof waitForCommit !== "function") return {};
  return {
    waitForCommit(this: unknown, transaction: string): boolean {
      receiverGuard(this);
      const result: unknown = waitForCommit.call(value, transaction);
      if (typeof result !== "boolean") {
        throw invalidArtifact(
          "the artifact returned a non-boolean commit wait result",
          artifactPath,
        );
      }
      return result;
    },
  };
}

export function nativeOptionalPresentation(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
  receiverGuard: NativeSessionReceiverGuard,
): Pick<NativeSessionHandle, "deferPresentation" | "presentCommit"> {
  const defer = value.deferPresentation;
  const present = value.presentCommit;
  if (typeof defer !== "function" || typeof present !== "function") return {};
  return {
    deferPresentation(this: unknown): void {
      receiverGuard(this);
      if (defer.call(value) !== undefined)
        throw invalidArtifact(
          "the artifact returned an invalid presentation admission",
          artifactPath,
        );
    },
    async presentCommit(this: unknown, transaction: string, discard: boolean): Promise<void> {
      receiverGuard(this);
      const result: unknown = present.call(value, transaction, discard);
      if (!(result instanceof Promise) || (await result) !== undefined)
        throw invalidArtifact(
          "the artifact returned an invalid presentation completion",
          artifactPath,
        );
    },
  };
}

function installNativeLoadedPresentationMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.deferPresentation !== undefined && handle.presentCommit !== undefined) {
    defineProperty(target, "deferPresentation", {
      value: function (this: unknown) {
        receiverGuard(this);
        handle.deferPresentation?.();
      },
    });
    defineProperty(target, "presentCommit", {
      value: function (this: unknown, transaction: string, discard: boolean) {
        receiverGuard(this);
        return handle.presentCommit?.(transaction, discard);
      },
    });
  }
}

export function installNativeLoadedSessionMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  installNativeLoadedPresentationMethods(target, handle, receiverGuard);
  if (handle.commitWithContext !== undefined) {
    defineProperty(target, "commitWithContext", {
      value: function (this: unknown, bytes: Uint8Array, context: NativeCommitContext) {
        receiverGuard(this);
        return handle.commitWithContext?.(bytes, context);
      },
    });
  }
  installNativeLoadedMotionMethods(target, handle, receiverGuard);
  if (handle.drainInputEventsWithProvenance !== undefined) {
    defineProperty(target, "drainInputEventsWithProvenance", {
      value: function (this: unknown, maximum: number) {
        receiverGuard(this);
        return handle.drainInputEventsWithProvenance?.(maximum);
      },
    });
  }
  if (handle.feedInputWithAdmission !== undefined) {
    defineProperty(target, "feedInputWithAdmission", {
      value: function (this: unknown, bytes: Uint8Array) {
        receiverGuard(this);
        return handle.feedInputWithAdmission?.(bytes);
      },
    });
  }
  installNativeLoadedInputDeadlineMethods(target, handle, receiverGuard);
  if (handle.eof !== undefined) {
    defineProperty(target, "eof", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.eof?.();
      },
    });
  }
  if (handle.signal !== undefined) {
    defineProperty(target, "signal", {
      value: function (this: unknown, signal: InputSignal) {
        receiverGuard(this);
        return handle.signal?.(signal);
      },
    });
  }
  if (handle.composition !== undefined) {
    defineProperty(target, "composition", {
      value: function (
        this: unknown,
        phase: InputCompositionPhase,
        preedit: string,
        cursor: number,
      ) {
        receiverGuard(this);
        return handle.composition?.(phase, preedit, cursor);
      },
    });
  }
  const { lastAppliedCommit } = handle;
  if (lastAppliedCommit !== undefined) {
    const read = function (this: unknown) {
      receiverGuard(this);
      return lastAppliedCommit.call(handle);
    };
    carryAppliedWitness(read, lastAppliedCommit);
    defineProperty(target, "lastAppliedCommit", { value: read });
  }
  installNativeLoadedObservationMethods(target, handle, receiverGuard);
  installNativeLoadedMouseModeLeaseMethod(target, handle, receiverGuard);
  installNativeLoadedTerminalSequenceMethod(target, handle, receiverGuard);
  installNativeLoadedSplitFooterMethods(target, handle, receiverGuard);
  installNativeLoadedMouseModeRestoreStatusMethod(target, handle, receiverGuard);
  installNativeLoadedFrameWarningsMethod(target, handle, receiverGuard);
  installNativeLoadedCompletionReceiptMethods(target, handle, receiverGuard);
  if (handle.peekOutputWithProvenance !== undefined) {
    defineProperty(target, "peekOutputWithProvenance", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.peekOutputWithProvenance?.() ?? null;
      },
    });
  }
  if (handle.drainOutputWithProvenance !== undefined) {
    defineProperty(target, "drainOutputWithProvenance", {
      value: function (this: unknown, maximum: number) {
        receiverGuard(this);
        return handle.drainOutputWithProvenance?.(maximum) ?? null;
      },
    });
  }
  if (handle.pendingReadyEvents !== undefined) {
    defineProperty(target, "pendingReadyEvents", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.pendingReadyEvents?.() ?? 0;
      },
    });
  }
  installNativeLoadedSessionRecoveryMethods(target, handle, receiverGuard);
  if (handle.waitForCommit !== undefined) {
    defineProperty(target, "waitForCommit", {
      value: function (this: unknown, transaction: string) {
        receiverGuard(this);
        return handle.waitForCommit?.(transaction) ?? false;
      },
    });
  }
  if (handle.pendingReadyInputEvents !== undefined) {
    defineProperty(target, "pendingReadyInputEvents", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.pendingReadyInputEvents?.() ?? 0;
      },
    });
  }
}

function installNativeLoadedTerminalSequenceMethod(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.writeTerminalSequence === undefined) return;
  defineProperty(target, "writeTerminalSequence", {
    value: function (this: unknown, sequence: Uint8Array) {
      receiverGuard(this);
      return handle.writeTerminalSequence?.(sequence);
    },
  });
}

function installNativeLoadedSplitFooterMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.setFooterRows !== undefined) {
    defineProperty(target, "setFooterRows", {
      value: function (this: unknown, rows: number) {
        receiverGuard(this);
        return handle.setFooterRows?.(rows);
      },
    });
  }
  if (handle.writeAbove !== undefined) {
    defineProperty(target, "writeAbove", {
      value: function (
        this: unknown,
        rows: readonly string[],
        ticket?: number,
        footerRows?: number,
        transaction?: string,
      ) {
        receiverGuard(this);
        return handle.writeAbove?.(rows, ticket, footerRows, transaction);
      },
    });
  }
  if (handle.wroteAbove !== undefined) {
    defineProperty(target, "wroteAbove", {
      value: function (this: unknown, ticket: number) {
        receiverGuard(this);
        return handle.wroteAbove?.(ticket);
      },
    });
  }
  if (handle.endFooterAnswers !== undefined) {
    defineProperty(target, "endFooterAnswers", {
      value: function (this: unknown) {
        receiverGuard(this);
        handle.endFooterAnswers?.();
      },
    });
  }
  if (handle.rewriteAbove !== undefined) {
    defineProperty(target, "rewriteAbove", {
      value: function (
        this: unknown,
        replaced: readonly string[] | null,
        rows: readonly string[],
        kept: number,
      ) {
        receiverGuard(this);
        return handle.rewriteAbove?.(replaced, rows, kept);
      },
    });
  }
  if (handle.clearScrollback !== undefined) {
    defineProperty(target, "clearScrollback", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.clearScrollback?.();
      },
    });
  }
  if (handle.suspendTerminal !== undefined) {
    defineProperty(target, "suspendTerminal", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.suspendTerminal?.();
      },
    });
  }
  if (handle.resumeTerminal !== undefined) {
    defineProperty(target, "resumeTerminal", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.resumeTerminal?.();
      },
    });
  }
  if (handle.replayTerminalModes !== undefined) {
    defineProperty(target, "replayTerminalModes", {
      value: function (this: unknown, resized: boolean) {
        receiverGuard(this);
        return handle.replayTerminalModes?.(resized);
      },
    });
  }
}

function installNativeLoadedMouseModeLeaseMethod(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.setMouseModeLease === undefined) return;
  defineProperty(target, "setMouseModeLease", {
    value: function (
      this: unknown,
      request: Parameters<NonNullable<NativeSessionHandle["setMouseModeLease"]>>[0],
    ) {
      receiverGuard(this);
      return handle.setMouseModeLease?.(request);
    },
  });
}

function installNativeLoadedMouseModeRestoreStatusMethod(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  const mouseModeRestoreStatus = handle.mouseModeRestoreStatus;
  if (mouseModeRestoreStatus === undefined) return;
  defineProperty(target, "mouseModeRestoreStatus", {
    value: function (this: unknown) {
      receiverGuard(this);
      return mouseModeRestoreStatus.call(handle);
    },
  });
}

function installNativeLoadedCompletionReceiptMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  const enableCompletionReceipts = handle.enableCompletionReceipts;
  const completionReceipt = handle.completionReceipt;
  if (enableCompletionReceipts !== undefined) {
    defineProperty(target, "enableCompletionReceipts", {
      value: function (this: unknown) {
        receiverGuard(this);
        enableCompletionReceipts.call(handle);
      },
    });
  }
  if (completionReceipt !== undefined) {
    defineProperty(target, "completionReceipt", {
      value: function (this: unknown, transaction: string) {
        receiverGuard(this);
        return completionReceipt.call(handle, transaction);
      },
    });
  }
}

function installNativeLoadedFrameWarningsMethod(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  const lastFrameWarnings = handle.lastFrameWarnings;
  if (lastFrameWarnings === undefined) return;
  defineProperty(target, "lastFrameWarnings", {
    value: function (this: unknown) {
      receiverGuard(this);
      return lastFrameWarnings.call(handle);
    },
  });
}

function installNativeLoadedObservationMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  installNativeLoadedTerminalObservationMethod(target, handle, receiverGuard);
  installNativeLoadedVectorGraphicsEvidenceMethods(target, handle, receiverGuard);
  installNativeLoadedHitTestMethod(target, handle, receiverGuard);
  installNativeLoadedInputCaretMethod(target, handle, receiverGuard);
  installNativeLoadedStyleInspectionMethods(target, handle, receiverGuard);
  if (handle.paintDetached !== undefined) {
    defineProperty(target, "paintDetached", {
      value: function (
        this: unknown,
        node: Parameters<NonNullable<NativeSessionHandle["paintDetached"]>>[0],
        columns: number,
      ) {
        receiverGuard(this);
        return handle.paintDetached?.(node, columns);
      },
    });
  }
  installNativeLoadedComputedStyleMethod(target, handle, receiverGuard);
  installNativeLoadedFrameInspectionMethods(target, handle, receiverGuard);
  if (handle.snapshot === undefined) return;
  defineProperty(target, "snapshot", {
    value: function (this: unknown) {
      receiverGuard(this);
      return handle.snapshot?.() ?? null;
    },
  });
}

function installNativeLoadedTerminalObservationMethod(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.terminalObservation === undefined) return;
  defineProperty(target, "terminalObservation", {
    value: function (this: unknown) {
      receiverGuard(this);
      return handle.terminalObservation?.() ?? null;
    },
  });
}

function installNativeLoadedVectorGraphicsEvidenceMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.bindHostRouteWitness !== undefined) {
    defineProperty(target, "bindHostRouteWitness", {
      value: function (
        this: unknown,
        witness: Parameters<NonNullable<NativeSessionHandle["bindHostRouteWitness"]>>[0],
      ) {
        receiverGuard(this);
        return handle.bindHostRouteWitness?.(witness) ?? false;
      },
    });
  }
  if (handle.nativeVectorGraphicsEvidence !== undefined) {
    defineProperty(target, "nativeVectorGraphicsEvidence", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.nativeVectorGraphicsEvidence?.() ?? null;
      },
    });
  }
}

function installNativeLoadedHitTestMethod(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.hitTest === undefined) return;
  defineProperty(target, "hitTest", {
    value: function (
      this: unknown,
      column: number,
      row: number,
      pointerId?: string | null,
      offsetColumn?: number,
      offsetRow?: number,
    ) {
      receiverGuard(this);
      return handle.hitTest?.(column, row, pointerId, offsetColumn, offsetRow) ?? null;
    },
  });
}

function installNativeLoadedInputCaretMethod(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.inputCaretAt === undefined) return;
  defineProperty(target, "inputCaretAt", {
    value: function (
      this: unknown,
      query: Parameters<NonNullable<NativeSessionHandle["inputCaretAt"]>>[0],
    ) {
      receiverGuard(this);
      return handle.inputCaretAt?.(query) ?? null;
    },
  });
}

function installNativeLoadedStyleInspectionMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.selectStyleInspection !== undefined) {
    defineProperty(target, "selectStyleInspection", {
      value: function (
        this: unknown,
        selection: Parameters<NonNullable<NativeSessionHandle["selectStyleInspection"]>>[0],
      ) {
        receiverGuard(this);
        handle.selectStyleInspection?.(selection);
      },
    });
  }
  if (handle.readStyleInspection !== undefined) {
    defineProperty(target, "readStyleInspection", {
      value: function (
        this: unknown,
        query: Parameters<NonNullable<NativeSessionHandle["readStyleInspection"]>>[0],
      ) {
        receiverGuard(this);
        return handle.readStyleInspection?.(query);
      },
    });
  }
}

function installNativeLoadedFrameInspectionMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.enableFrameInspection !== undefined) {
    defineProperty(target, "enableFrameInspection", {
      value: function (this: unknown, enabled: boolean) {
        receiverGuard(this);
        handle.enableFrameInspection?.(enabled);
      },
    });
  }
  if (handle.readFrameInspection !== undefined) {
    defineProperty(target, "readFrameInspection", {
      value: function (
        this: unknown,
        query: Parameters<NonNullable<NativeSessionHandle["readFrameInspection"]>>[0],
      ) {
        receiverGuard(this);
        return handle.readFrameInspection?.(query);
      },
    });
  }
}

function installNativeLoadedMotionMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.startMotion !== undefined) {
    defineProperty(target, "startMotion", {
      value: function (
        this: unknown,
        request: Parameters<NonNullable<NativeSessionHandle["startMotion"]>>[0],
      ) {
        receiverGuard(this);
        return handle.startMotion?.(request) ?? null;
      },
    });
  }
  if (handle.pollMotion !== undefined) {
    defineProperty(target, "pollMotion", {
      value: function (this: unknown, maximum: number) {
        receiverGuard(this);
        return handle.pollMotion?.(maximum) ?? [];
      },
    });
  }
  if (handle.nextMotionWake !== undefined) {
    defineProperty(target, "nextMotionWake", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.nextMotionWake?.() ?? null;
      },
    });
  }
  if (handle.motionWakeDelayMicros !== undefined) {
    defineProperty(target, "motionWakeDelayMicros", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.motionWakeDelayMicros?.() ?? null;
      },
    });
  }
  if (handle.motionWakeHeld !== undefined) {
    defineProperty(target, "motionWakeHeld", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.motionWakeHeld?.() ?? false;
      },
    });
  }
  if (handle.pendingMotion !== undefined) {
    defineProperty(target, "pendingMotion", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.pendingMotion?.() ?? 0;
      },
    });
  }
  if (handle.commitMotionFrame !== undefined) {
    defineProperty(target, "commitMotionFrame", {
      value: function (
        this: unknown,
        identity: string,
        generation: string,
        sequence: string,
        transaction: string,
        accepted: boolean,
      ) {
        receiverGuard(this);
        return handle.commitMotionFrame?.(identity, generation, sequence, transaction, accepted);
      },
    });
  }
  if (handle.cancelMotion !== undefined) {
    defineProperty(target, "cancelMotion", {
      value: function (this: unknown, identity: string, generation: string) {
        receiverGuard(this);
        return handle.cancelMotion?.(identity, generation) ?? false;
      },
    });
  }
  if (handle.testAdvanceMotionClock !== undefined) {
    defineProperty(target, "testAdvanceMotionClock", {
      value: function (this: unknown, millis: number) {
        receiverGuard(this);
        handle.testAdvanceMotionClock?.(millis);
      },
    });
  }
}

function installNativeLoadedInputDeadlineMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.pendingInputDeadline !== undefined) {
    defineProperty(target, "pendingInputDeadline", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.pendingInputDeadline?.();
      },
    });
  }
  if (handle.advanceInput !== undefined) {
    defineProperty(target, "advanceInput", {
      value: function (this: unknown, generation: string) {
        receiverGuard(this);
        return handle.advanceInput?.(generation);
      },
    });
  }
}

function installNativeLoadedSessionRecoveryMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.failedCommitTransaction !== undefined) {
    defineProperty(target, "failedCommitTransaction", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.failedCommitTransaction?.() ?? null;
      },
    });
  }
  if (handle.failedCommitRequiresRecovery !== undefined) {
    defineProperty(target, "failedCommitRequiresRecovery", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.failedCommitRequiresRecovery?.() ?? false;
      },
    });
  }
  if (handle.outputRecoveryTransaction !== undefined) {
    defineProperty(target, "outputRecoveryTransaction", {
      value: function (this: unknown) {
        receiverGuard(this);
        return handle.outputRecoveryTransaction?.() ?? null;
      },
    });
  }
}
