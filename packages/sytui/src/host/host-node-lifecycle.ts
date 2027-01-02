import {
  NodeTerminalHostError,
  type NodeHostCloseReport,
  type NodeHostReadReceipt,
  type NodeHostTeardownIssue,
  type NodeHostTeardownStage,
  type NodeHostTeardownStep,
  type NodeHostTeardownTimer,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHostSnapshot,
} from "./host-node-contracts.ts";
import type { NodeTerminalHostRuntime } from "./host-node-construction.ts";
import {
  assertActiveHost,
  parseProbeBrokerSnapshot,
  requireHandleCloseResult,
  requireHandleOpenResult,
  requireSessionCloseReport,
  requireTeardownTimer,
  toHostError,
  validateHostRoute,
} from "./host-node-validation.ts";
import {
  closeOutcome,
  lateResultIssues,
  observeOperation,
  openValidationError,
  probeCloseIssues,
  recordRejectedOrTimedOut,
  recordHandleStep,
  sessionCloseIssues,
  stepOutcome,
  teardownIssue,
  type BoundedOperation,
  type ObservedOperation,
  type TeardownDeadline,
} from "./host-node-teardown.ts";
import type { PlatformAdapterAccepted } from "./platform-adapter.ts";
import type { ProbeBrokerSnapshot } from "./probe-contracts.ts";
import type { SessionCloseReport } from "./session.ts";
import { nativeOutputCloseError } from "./native-output.ts";

/** Reads begun ahead of the consumer stop here; the consumer's own reads continue the stream. */
const MAXIMUM_PRIMED_READS = 8;
/**
 * The consumer may wait for a frame that a stopped terminal never takes, while a key is to end the
 * app, or for one that waits for its pictures, while a click is for the page still on the screen.
 */
const MAXIMUM_PRIMED_READS_WHILE_STOPPED = 4096;

export class NodeTerminalHostLifecycle {
  readonly #runtime: NodeTerminalHostRuntime;
  /** The last primed read has ended at the limit, without another one behind it. */
  #primingEnded = false;

  constructor(runtime: NodeTerminalHostRuntime) {
    this.#runtime = runtime;
  }

  open(): Promise<NodeTerminalHostSnapshot> {
    const runtime = this.#runtime;
    if (runtime.state === "active") return Promise.resolve(runtime.snapshot);
    if (runtime.state === "opening" && runtime.openOperation !== null) {
      return runtime.openOperation;
    }
    if (runtime.state !== "new") {
      return Promise.reject(new NodeTerminalHostError("SYTUI_HOST_INVALID_STATE"));
    }
    let accepted: PlatformAdapterAccepted;
    try {
      accepted = this.validateBeforeOpen();
    } catch (cause: unknown) {
      return Promise.reject(openValidationError(cause));
    }
    runtime.accepted = accepted;
    runtime.state = "opening";
    const operation = Promise.resolve().then(() => this.finishOpen(accepted));
    runtime.openOperation = operation;
    return operation;
  }

  async read(): Promise<NodeHostReadReceipt> {
    const runtime = this.#runtime;
    runtime.handle.inputTaken?.(runtime.interruptReads.size > 0);
    const operation = runtime.primedReads.shift() ?? this.readNow();
    try {
      return await operation;
    } finally {
      runtime.interruptReads.delete(operation);
    }
  }

  /**
   * Start reading now and keep reading until the caller takes over, so input
   * that arrives before the first `read()` call, such as probe replies during
   * the first commit, reaches the attached ingress. Reads that ended at the
   * limit go on once the terminal has stopped.
   */
  primeRead(): void {
    const runtime = this.#runtime;
    if (runtime.state !== "active") return;
    if (runtime.primedReads.length > 0 && !(this.#primingEnded && this.#primesOnWhileStopped()))
      return;
    this.queuePrimedRead();
  }

  private queuePrimedRead(): void {
    const runtime = this.#runtime;
    this.#primingEnded = false;
    const operation = this.readNow();
    runtime.primedReads.push(operation);
    void this.continuePrimedRead(operation);
  }

  private async continuePrimedRead(operation: Promise<NodeHostReadReceipt>): Promise<void> {
    const runtime = this.#runtime;
    try {
      const receipt = await operation;
      // Probe traffic is already admitted to native input; retaining it must
      // not exhaust the bounded queue before startup proof completes.
      if (
        receipt.outcome === "events" &&
        (receipt.events.length === 0 ||
          (receipt.nativeRouted === true &&
            receipt.events.every((event) => event.type === "reply")))
      ) {
        const index = runtime.primedReads.indexOf(operation);
        if (index < 0) return;
        void runtime.primedReads.splice(index, 1);
        runtime.interruptReads.delete(operation);
        if (runtime.state === "active") this.queuePrimedRead();
        return;
      }
    } catch {
      // A failed primed read stays retained for its consumer, which reports it; probing stops here.
      return;
    }
    if (runtime.state !== "active" || !runtime.primedReads.includes(operation)) return;
    if (runtime.primedReads.length < MAXIMUM_PRIMED_READS || this.#primesOnWhileStopped())
      this.queuePrimedRead();
    else this.#primingEnded = true;
  }

  #primesOnWhileStopped(): boolean {
    const { primedReads, reader } = this.#runtime;
    return (
      primedReads.length < MAXIMUM_PRIMED_READS_WHILE_STOPPED &&
      reader.nativeInputIngress?.outputStopped?.() === true
    );
  }

  private readNow(): Promise<NodeHostReadReceipt> {
    const runtime = this.#runtime;
    assertActiveHost(runtime.state);
    const operation: Promise<NodeHostReadReceipt> = runtime.readTail.then(() =>
      runtime.reader.read((waits) => {
        if (waits) runtime.interruptReads.add(operation);
        else runtime.interruptReads.delete(operation);
      }),
    );
    runtime.readTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  close(): Promise<NodeHostCloseReport> {
    const runtime = this.#runtime;
    if (runtime.closeOperation !== null) return runtime.closeOperation;
    runtime.state = "closing";
    runtime.openCancellationResolve();
    runtime.readCancellationResolve();
    runtime.nativeOutputBarriers.rejectAll(nativeOutputCloseError());
    runtime.reader.beginClose();
    const operation = Promise.resolve().then(() => this.finishClose());
    runtime.closeOperation = operation;
    return operation;
  }

  private async finishOpen(accepted: PlatformAdapterAccepted): Promise<NodeTerminalHostSnapshot> {
    const runtime = this.#runtime;
    try {
      this.assertStillOpening();
      runtime.handleOwnershipAttempted = true;
      const handleAttempt = observeOperation(() => runtime.handle.open(accepted.open)).then(
        (result) => {
          if (result.kind === "rejected") return result;
          try {
            return Object.freeze({
              kind: "fulfilled" as const,
              value: requireHandleOpenResult(result.value),
            });
          } catch (cause: unknown) {
            return Object.freeze({ kind: "rejected" as const, cause });
          }
        },
      );
      runtime.handleOpenAttempt = handleAttempt;
      const handleResult = await this.waitForOpenAttempt(handleAttempt);
      if (handleResult.kind === "rejected") throw handleResult.cause;
      const opened = handleResult.value;
      if (opened.outcome !== "opened") {
        throw new NodeTerminalHostError("SYTUI_HOST_HANDLE_REFUSED");
      }
      this.assertStillOpening();
      const sessionAttempt = observeOperation(() => runtime.session.open());
      runtime.sessionOpenAttempt = sessionAttempt;
      const sessionResult = await this.waitForOpenAttempt(sessionAttempt);
      if (sessionResult.kind === "rejected") throw sessionResult.cause;
      this.assertStillOpening();
      runtime.state = "active";
      return runtime.snapshot;
    } catch (cause: unknown) {
      const error = toHostError("open host", cause, "SYTUI_HOST_OPEN_FAILURE");
      if (runtime.state === "opening") runtime.state = "failed";
      await this.close();
      throw error;
    }
  }

  private assertStillOpening(): void {
    const { state } = this.#runtime;
    if (state === "opening") return;
    throw new NodeTerminalHostError("SYTUI_HOST_OPEN_FAILURE");
  }

  private async waitForOpenAttempt<Value>(
    attempt: Promise<ObservedOperation<Value>>,
  ): Promise<ObservedOperation<Value>> {
    const runtime = this.#runtime;
    const result = await Promise.race([
      attempt.then((value) => Object.freeze({ kind: "attempt" as const, value })),
      runtime.openCancellation.then(() => Object.freeze({ kind: "cancelled" as const })),
    ]);
    if (result.kind === "cancelled") {
      throw new NodeTerminalHostError("SYTUI_HOST_OPEN_FAILURE");
    }
    return result.value;
  }

  private async finishClose(): Promise<NodeHostCloseReport> {
    const runtime = this.#runtime;
    const steps: NodeHostTeardownStep[] = [];
    const issues: NodeHostTeardownIssue[] = [];
    const startedAtMs = this.tryReadClock(issues);
    const deadline = this.createTeardownDeadline();

    const probes = await this.runBounded("probes", () => runtime.probes.close(), deadline);
    this.recordProbeStep(probes, steps, issues);

    const session = await this.runBounded("session", () => this.closeSession(), deadline);
    this.recordSessionStep(session, steps, issues);

    const accepted = runtime.accepted;
    if (runtime.handleOwnershipAttempted && accepted !== null) {
      const handle = await this.runBounded("handle", () => this.closeHandle(accepted), deadline);
      recordHandleStep(handle, steps, issues, runtime.reader.activeHandleRead !== null);
    } else {
      steps.push(Object.freeze({ stage: "handle", outcome: "skipped" }));
    }

    const cancellationError = deadline.cancel();
    if (cancellationError !== null) {
      issues.push(teardownIssue("session", "failed", cancellationError));
    }
    runtime.state = "closed";
    const finishedAtMs = this.tryReadClock(issues);
    return Object.freeze({
      startedAtMs,
      finishedAtMs,
      steps: Object.freeze(steps),
      issues: Object.freeze(issues),
      outcome: closeOutcome(issues),
    });
  }

  private closeHandle(accepted: PlatformAdapterAccepted): Promise<NodeTerminalHandleCloseResult> {
    const runtime = this.#runtime;
    if (runtime.handleCloseOperation !== null) return runtime.handleCloseOperation;
    const operation = Promise.resolve().then(async () => {
      const openAttempt = runtime.handleOpenAttempt;
      if (openAttempt !== null) await openAttempt;
      const result: unknown = await runtime.handle.close(accepted.teardown);
      return requireHandleCloseResult(result);
    });
    runtime.handleCloseOperation = operation;
    return operation;
  }

  private closeSession(): Promise<SessionCloseReport> {
    const runtime = this.#runtime;
    if (runtime.sessionCloseOperation !== null) return runtime.sessionCloseOperation;
    const operation = Promise.resolve().then(async () => {
      await runtime.reader.whenNativeInputSettled();
      await runtime.writeTail;
      const openAttempt = runtime.sessionOpenAttempt;
      if (openAttempt !== null) await openAttempt;
      const result: unknown = await runtime.session.close();
      return requireSessionCloseReport(result);
    });
    runtime.sessionCloseOperation = operation;
    return operation;
  }

  private validateBeforeOpen(): PlatformAdapterAccepted {
    const runtime = this.#runtime;
    return validateHostRoute(
      runtime.adapter,
      runtime.route,
      runtime.session.snapshot,
      runtime.capabilities.snapshot,
      runtime.probes.snapshot,
    );
  }

  private async runBounded<Value>(
    stage: NodeHostTeardownStage,
    action: () => Value | Promise<Value>,
    deadline: TeardownDeadline,
  ): Promise<BoundedOperation<Value>> {
    const operation = observeOperation(action);
    const result = await Promise.race([operation, deadline.result]);
    if (result.kind === "fulfilled" || result.kind === "rejected") return result;
    this.trackLateOperation(stage, operation);
    if (result.kind === "deadline-failed") {
      return Object.freeze({ kind: "rejected", cause: result.cause });
    }
    return Object.freeze({ kind: "timed-out" });
  }

  private recordProbeStep(
    result: BoundedOperation<ProbeBrokerSnapshot>,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "fulfilled") {
      const snapshot = parseProbeBrokerSnapshot(result.value);
      if (snapshot instanceof NodeTerminalHostError) {
        steps.push(Object.freeze({ stage: "probes", outcome: "failed" }));
        issues.push(teardownIssue("probes", "failed", snapshot));
        return;
      }
      const probeIssues = probeCloseIssues(snapshot);
      if (probeIssues.length === 0) {
        steps.push(Object.freeze({ stage: "probes", outcome: "completed" }));
        return;
      }
      const outcome = stepOutcome(probeIssues);
      steps.push(Object.freeze({ stage: "probes", outcome }));
      issues.push(...probeIssues);
      return;
    }
    recordRejectedOrTimedOut("probes", result, steps, issues);
  }

  private recordSessionStep(
    result: BoundedOperation<SessionCloseReport>,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "fulfilled") {
      const sessionIssues = sessionCloseIssues(result.value);
      const outcome = stepOutcome(sessionIssues);
      steps.push(Object.freeze({ stage: "session", outcome }));
      issues.push(...sessionIssues);
      return;
    }
    recordRejectedOrTimedOut("session", result, steps, issues);
  }

  private createTeardownDeadline(): TeardownDeadline {
    const runtime = this.#runtime;
    let timer: NodeHostTeardownTimer;
    try {
      const candidate: unknown = runtime.teardownScheduler.schedule(runtime.teardownTimeoutMs);
      timer = requireTeardownTimer(candidate);
    } catch (cause: unknown) {
      const error = toHostError("schedule teardown deadline", cause, "SYTUI_HOST_TEARDOWN_FAILURE");
      return Object.freeze({
        result: Promise.resolve(Object.freeze({ kind: "deadline-failed" as const, cause: error })),
        cancel: () => null,
      });
    }
    const result = observeOperation(() => timer.expired).then((observed) =>
      observed.kind === "fulfilled"
        ? Object.freeze({ kind: "deadline-expired" as const })
        : Object.freeze({ kind: "deadline-failed" as const, cause: observed.cause }),
    );
    return Object.freeze({
      result,
      cancel: () => {
        try {
          timer.cancel();
          return null;
        } catch (cause: unknown) {
          return toHostError("cancel teardown deadline", cause, "SYTUI_HOST_TEARDOWN_FAILURE");
        }
      },
    });
  }

  private tryReadClock(issues: NodeHostTeardownIssue[]): number | null {
    try {
      return this.#runtime.readClock();
    } catch (cause: unknown) {
      issues.push(
        teardownIssue(
          "session",
          "failed",
          toHostError("read teardown clock", cause, "SYTUI_HOST_CLOCK_INVALID"),
        ),
      );
      return null;
    }
  }

  private trackLateOperation<Value>(
    stage: NodeHostTeardownStage,
    operation: Promise<ObservedOperation<Value>>,
  ): void {
    const runtime = this.#runtime;
    void operation.then((result) => {
      if (result.kind === "rejected") {
        runtime.lateTeardownIssues.push(
          teardownIssue(
            stage,
            "failed",
            toHostError(`${stage} teardown`, result.cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
          ),
        );
        return undefined;
      }
      return runtime.lateTeardownIssues.push(...lateResultIssues(stage, result.value));
    });
  }
}
