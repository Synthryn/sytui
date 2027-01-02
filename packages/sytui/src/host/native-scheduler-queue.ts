import { at } from "../runtime/indexed.ts";
import type {
  NativeCommitAcknowledgement,
  NativeCommitSubmission,
  NativeSemanticEvent,
} from "./native.ts";
import {
  admitNativeReconciliation,
  drainNativeCommitEvents,
  drainNativeInputSource,
  type NativeSliceSourceDrainResult,
} from "./native-scheduler-drain.ts";
import {
  NativeSliceAdmissionCollisionError,
  isFullFrameSubmission,
  type NativeSliceDrainReport,
  type NativeSlicePriority,
} from "./native-scheduler-validation.ts";
import { isNativeUint8Array, nativeFailure } from "../runtime/native-safe.ts";
import { isNativeOutputStopped } from "./native-session-runtime-private.ts";
import type { NativeSliceSchedulerState } from "./native-scheduler-state.ts";
import type { NativeSliceCommitSubmission } from "./native-scheduler-types.ts";

export interface NativeSliceSchedulerQueueHandlers {
  readonly reportEventError: (error: unknown, event: NativeSemanticEvent) => Promise<void>;
  readonly reportInputError: (error: unknown) => Promise<void>;
  readonly failTerminal: (error: unknown) => void;
}

export class NativeSliceSchedulerQueue {
  readonly #state: NativeSliceSchedulerState;
  readonly #handlers: NativeSliceSchedulerQueueHandlers;

  constructor(state: NativeSliceSchedulerState, handlers: NativeSliceSchedulerQueueHandlers) {
    this.#state = state;
    this.#handlers = handlers;
  }

  async drain(): Promise<NativeSliceDrainReport> {
    let commitDrained = 0;
    let inputDrained = 0;
    let failures = 0;
    let acknowledgement: NativeCommitAcknowledgement | null = null;
    let priority: NativeSlicePriority | null = null;
    this.#state.wakePending = false;
    if (
      this.#state.closed ||
      (this.#state.signal?.aborted ?? false) ||
      this.#state.session.isDisposed()
    ) {
      return this.report(
        commitDrained,
        inputDrained,
        priority,
        false,
        failures,
        acknowledgement,
        true,
      );
    }

    let pending = this.pendingCounts();
    if (pending.commits === 0 && pending.input === 0 && this.#state.wakePending) {
      // A native wake can race the queue-count read; confirm the edge once.
      pending = this.pendingCounts();
    }
    if (pending.commits === 0) this.#state.onNativeWake?.();
    if (pending.commits === 0 && pending.input === 0) {
      this.#state.wakePending = false;
      if (this.#state.onOutputPending !== undefined && this.#state.session.pendingOutput() > 0) {
        await this.#state.onOutputPending();
      }
      return this.report(
        commitDrained,
        inputDrained,
        priority,
        false,
        failures,
        acknowledgement,
        false,
      );
    }

    let source = this.chooseSource(pending);
    let result = await this.drainSource(source);
    if (result.source === null) {
      const other: "input" | "commit" = source === "input" ? "commit" : "input";
      if (pending[other === "input" ? "input" : "commits"] > 0) {
        source = other;
        result = await this.drainSource(source);
      }
    }
    priority = result.source;
    if (result.source !== null) {
      this.#state.nextPriority = result.source === "input" ? "commit" : "input";
    }
    commitDrained = result.commitDrained;
    inputDrained = result.inputDrained;
    failures += result.failures;
    acknowledgement = result.acknowledgement;

    if (this.#state.closed || (this.#state.signal?.aborted ?? false)) {
      return this.report(
        commitDrained,
        inputDrained,
        priority,
        false,
        failures,
        acknowledgement,
        true,
      );
    }
    let remaining = this.pendingCounts();
    let more = remaining.commits > 0 || remaining.input > 0;
    // Same race as above.
    if (!more && this.#state.wakePending) {
      remaining = this.pendingCounts();
      more = remaining.commits > 0 || remaining.input > 0;
    }
    if (!more) this.#state.wakePending = false;
    return this.report(
      commitDrained,
      inputDrained,
      priority,
      more,
      failures,
      acknowledgement,
      false,
    );
  }

  /**
   * Takes input in beside a drain that waits for a frame: a terminal that has stopped reading
   * holds the frame up for as long as it likes, and a key may be what ends the app.
   */
  async drainInputWhileStopped(): Promise<void> {
    while (this.#isOutputStopped() && this.pendingCounts().input > 0) {
      const { source } = await this.drainSource("input");
      this.#state.endTurn();
      if (source === null) return;
    }
  }

  #isOutputStopped(): boolean {
    const { closed, session, signal } = this.#state;
    return (
      !closed && signal?.aborted !== true && !session.isDisposed() && isNativeOutputStopped(session)
    );
  }

  pendingCounts(): { readonly commits: number; readonly input: number } {
    return {
      commits: this.#state.session.pendingReadyEvents?.() ?? this.#state.session.pendingEvents(),
      input:
        this.#state.session.pendingReadyInputEvents?.() ?? this.#state.session.pendingInputEvents(),
    };
  }

  private chooseSource(pending: {
    readonly commits: number;
    readonly input: number;
  }): "input" | "commit" {
    if (pending.commits === 0) return "input";
    if (pending.input === 0) return "commit";
    return this.#isOutputStopped() ? "input" : this.#state.nextPriority;
  }

  private async drainSource(source: "input" | "commit"): Promise<NativeSliceSourceDrainResult> {
    if (source === "input") {
      const result = await drainNativeInputSource({
        session: this.#state.session,
        maxDrain: this.#state.maxDrain,
        callbackRegistry: this.#state.callbackRegistry,
        onInput: this.#state.onInput,
        onInputRecords: this.#state.onInputRecords,
        reportInputError: (error) => this.#handlers.reportInputError(error),
      });
      this.#state.inputTaken += result.inputDrained;
      return result;
    }

    const events = drainNativeCommitEvents({
      session: this.#state.session,
      maxDrain: this.#state.maxDrain,
      onCommitFailure: this.#state.onCommitFailure,
      onCommitAdmitted: this.#state.onCommitAdmitted,
      commit: (submission) => this.commit(submission),
      pendingAdmissions: this.#state.pendingAdmissions,
      registerAdmission: (acknowledgement, submission) =>
        this.registerAdmission(acknowledgement, submission),
      retireAdmission: (transaction) => this.retireAdmission(transaction),
      recoveryLineage: this.#state.recoveryLineage,
      failTerminal: (error) => this.#handlers.failTerminal(error),
    });
    if (events.length === 0) {
      return {
        source: null,
        commitDrained: 0,
        inputDrained: 0,
        failures: 0,
        acknowledgement: null,
      };
    }
    let failures = 0;
    const firstEvent = at(events, 0);
    if (this.#state.onEvents !== undefined) {
      try {
        await this.#state.onEvents(events);
      } catch (error: unknown) {
        failures += 1;
        await this.#handlers.reportEventError(error, firstEvent);
      }
    }

    let acknowledgement: NativeCommitAcknowledgement | null = null;
    if (!this.#state.closed && !(this.#state.signal?.aborted ?? false)) {
      try {
        const nextBatch = await this.#state.reconcile(events);
        if (!this.#state.closed && !(this.#state.signal?.aborted ?? false) && nextBatch !== null) {
          acknowledgement = admitNativeReconciliation(
            nextBatch,
            this.commit.bind(this),
            this.registerAdmission.bind(this),
            this.#state.onCommitAdmitted,
            this.#handlers.failTerminal,
          );
        }
      } catch (error: unknown) {
        if (
          error instanceof NativeSliceAdmissionCollisionError ||
          this.#state.terminalFailureNotified
        ) {
          throw error;
        }
        failures += 1;
        await this.#handlers.reportEventError(error, firstEvent);
      }
    }
    return {
      source,
      commitDrained: events.length,
      inputDrained: 0,
      failures,
      acknowledgement,
    };
  }

  private commit(submission: NativeCommitSubmission | Uint8Array): NativeCommitAcknowledgement {
    if (isNativeUint8Array(submission)) return this.#state.session.commit(submission);
    if (submission.context !== undefined) {
      const commitWithContext = this.#state.session.commitWithContext;
      if (commitWithContext === undefined) {
        throw new Error("native session cannot admit a context-bearing commit");
      }
      return commitWithContext.call(this.#state.session, submission.bytes, submission.context);
    }
    return this.#state.session.commit(submission.bytes);
  }

  private registerAdmission(
    acknowledgement: NativeCommitAcknowledgement,
    submission: NativeSliceCommitSubmission,
  ): void {
    if (!acknowledgement.accepted) {
      const failure = new Error("native session rejected an admitted commit");
      if (isFullFrameSubmission(submission)) this.#handlers.failTerminal(failure);
      throw failure;
    }
    let transaction: unknown;
    try {
      transaction = acknowledgement.transaction;
    } catch (error: unknown) {
      const failure = nativeFailure(error, "native commit acknowledgement transaction is invalid");
      this.#handlers.failTerminal(failure);
      throw failure;
    }
    if (typeof transaction !== "string") {
      const failure = new Error("native commit acknowledgement transaction is invalid");
      this.#handlers.failTerminal(failure);
      throw failure;
    }
    if (this.#state.pendingAdmissions.has(transaction)) {
      const failure = new NativeSliceAdmissionCollisionError(transaction);
      this.#handlers.failTerminal(failure);
      throw failure;
    }
    this.#state.pendingAdmissions.set(
      transaction,
      Object.freeze({ fullFrame: isFullFrameSubmission(submission) }),
    );
  }

  private retireAdmission(transaction: string): void {
    this.#state.pendingAdmissions.delete(transaction);
    this.#state.recoveryLineage.delete(transaction);
  }

  private report(
    commitDrained: number,
    inputDrained: number,
    priority: NativeSlicePriority | null,
    more: boolean,
    failures: number,
    acknowledgement: NativeCommitAcknowledgement | null,
    cancelled: boolean,
  ): NativeSliceDrainReport {
    return {
      drained: commitDrained + inputDrained,
      commitDrained,
      inputDrained,
      priority,
      more,
      failures,
      acknowledgement,
      cancelled,
    };
  }
}
