import type { InputCompositionPhase, InputParserSignal } from "./input-parser-types.ts";
import type {
  NativeCommitContext,
  NativeInputFeedAcknowledgement,
  NativeSessionHandle,
} from "./native.ts";

/** Installs optional methods only when the loaded artifact exposes them. */
export function installNativeLoadedSessionMethods(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
): void {
  if (handle.commitWithContext !== undefined) {
    Object.defineProperty(target, "commitWithContext", {
      value: (bytes: Uint8Array, context: NativeCommitContext) =>
        handle.commitWithContext?.(bytes, context),
    });
  }
  if (handle.drainInputEventsWithProvenance !== undefined) {
    Object.defineProperty(target, "drainInputEventsWithProvenance", {
      value: (maximum: number) => handle.drainInputEventsWithProvenance?.(maximum),
    });
  }
  if (handle.feedInputWithAdmission !== undefined) {
    Object.defineProperty(target, "feedInputWithAdmission", {
      value: (bytes: Uint8Array) => handle.feedInputWithAdmission?.(bytes),
    });
  }
  if (handle.eof !== undefined) {
    Object.defineProperty(target, "eof", { value: () => handle.eof?.() });
  }
  if (handle.signal !== undefined) {
    Object.defineProperty(target, "signal", {
      value: (signal: InputParserSignal): NativeInputFeedAcknowledgement | undefined =>
        handle.signal?.(signal),
    });
  }
  if (handle.composition !== undefined) {
    Object.defineProperty(target, "composition", {
      value: (
        phase: InputCompositionPhase,
        preedit: string,
        cursor: number,
      ): NativeInputFeedAcknowledgement | undefined => handle.composition?.(phase, preedit, cursor),
    });
  }
  if (handle.lastAppliedCommit !== undefined) {
    Object.defineProperty(target, "lastAppliedCommit", {
      value: () => handle.lastAppliedCommit?.() ?? null,
    });
  }
  if (handle.peekOutputWithProvenance !== undefined) {
    Object.defineProperty(target, "peekOutputWithProvenance", {
      value: () => handle.peekOutputWithProvenance?.() ?? null,
    });
  }
  if (handle.drainOutputWithProvenance !== undefined) {
    Object.defineProperty(target, "drainOutputWithProvenance", {
      value: (maximum: number) => handle.drainOutputWithProvenance?.(maximum) ?? null,
    });
  }
  if (handle.pendingReadyEvents !== undefined) {
    Object.defineProperty(target, "pendingReadyEvents", {
      value: () => handle.pendingReadyEvents?.() ?? 0,
    });
  }
  if (handle.waitForCommit !== undefined) {
    Object.defineProperty(target, "waitForCommit", {
      value: (transaction: string) => handle.waitForCommit?.(transaction) ?? false,
    });
  }
  if (handle.pendingReadyInputEvents !== undefined) {
    Object.defineProperty(target, "pendingReadyInputEvents", {
      value: () => handle.pendingReadyInputEvents?.() ?? 0,
    });
  }
}
