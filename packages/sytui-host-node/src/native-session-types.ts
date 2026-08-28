import type { NativeSessionHandle } from "./native.ts";

export interface NativeSessionConstructor {
  new (): unknown;
}

export interface NativeBindingCandidate extends Readonly<Record<string, unknown>> {
  readonly NativeSession: NativeSessionConstructor;
  readonly create: (...args: readonly unknown[]) => unknown;
}

export interface NativeSessionValue extends Readonly<Record<string, unknown>> {
  readonly dispose: (...args: readonly unknown[]) => unknown;
  readonly isDisposed: (...args: readonly unknown[]) => unknown;
  readonly commit: (...args: readonly unknown[]) => unknown;
  readonly commit_with_context?: (...args: readonly unknown[]) => unknown;
  readonly commitWithContext?: (...args: readonly unknown[]) => unknown;
  readonly render_custom_surface?: (...args: readonly unknown[]) => unknown;
  readonly renderCustomSurface?: (...args: readonly unknown[]) => unknown;
  readonly drainEvents: (...args: readonly unknown[]) => unknown;
  readonly pendingEvents: (...args: readonly unknown[]) => unknown;
  readonly pending_ready_events?: (...args: readonly unknown[]) => unknown;
  readonly pendingReadyEvents?: (...args: readonly unknown[]) => unknown;
  readonly wait_for_commit?: (...args: readonly unknown[]) => unknown;
  readonly waitForCommit?: (...args: readonly unknown[]) => unknown;
  readonly feedInput: (...args: readonly unknown[]) => unknown;
  readonly feed_input_with_admission?: (...args: readonly unknown[]) => unknown;
  readonly feedInputWithAdmission?: (...args: readonly unknown[]) => unknown;
  readonly eof?: (...args: readonly unknown[]) => unknown;
  readonly signal?: (...args: readonly unknown[]) => unknown;
  readonly composition?: (...args: readonly unknown[]) => unknown;
  readonly drainInputEvents: (...args: readonly unknown[]) => unknown;
  readonly drain_input_events_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly drainInputEventsWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly pendingInputEvents: (...args: readonly unknown[]) => unknown;
  readonly pending_ready_input_events?: (...args: readonly unknown[]) => unknown;
  readonly pendingReadyInputEvents?: (...args: readonly unknown[]) => unknown;
  readonly resize: (...args: readonly unknown[]) => unknown;
  readonly drainOutput: (...args: readonly unknown[]) => unknown;
  readonly pendingOutput: (...args: readonly unknown[]) => unknown;
  readonly lastFrameRevision: (...args: readonly unknown[]) => unknown;
  readonly last_applied_commit?: (...args: readonly unknown[]) => unknown;
  readonly lastAppliedCommit?: (...args: readonly unknown[]) => unknown;
  readonly peek_output_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly peekOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly drain_output_with_provenance?: (...args: readonly unknown[]) => unknown;
  readonly drainOutputWithProvenance?: (...args: readonly unknown[]) => unknown;
  readonly setWakeHandler: (...args: readonly unknown[]) => unknown;
  readonly wakeCount: (...args: readonly unknown[]) => unknown;
}

export type NativeOptionalSessionMethods = Pick<
  NativeSessionHandle,
  | "renderCustomSurface"
  | "pendingReadyEvents"
  | "waitForCommit"
  | "pendingReadyInputEvents"
  | "commitWithContext"
  | "drainInputEventsWithProvenance"
  | "feedInputWithAdmission"
  | "eof"
  | "signal"
  | "composition"
  | "lastAppliedCommit"
  | "peekOutputWithProvenance"
  | "drainOutputWithProvenance"
>;
