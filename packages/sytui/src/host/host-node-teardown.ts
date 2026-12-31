import { PlatformAdapterError } from "./platform-adapter.ts";
import type { ProbeBrokerSnapshot } from "./probe-contracts.ts";
import type { SessionCloseReport } from "./session.ts";
import {
  NodeTerminalHostError,
  outputFailure,
  type NodeHostCloseReport,
  type NodeHostTeardownIssue,
  type NodeHostTeardownStage,
  type NodeHostTeardownStep,
  type NodeTerminalHandleCloseResult,
} from "./host-node-contracts.ts";
import {
  parseProbeBrokerSnapshot,
  requireHandleCloseResult,
  requireSessionCloseReport,
  toHostError,
} from "./host-node-validation.ts";

export type ObservedOperation<Value> =
  | Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;

export type BoundedOperation<Value> =
  | ObservedOperation<Value>
  | Readonly<{ readonly kind: "timed-out" }>;

type TeardownDeadlineResult =
  | Readonly<{ readonly kind: "deadline-expired" }>
  | Readonly<{ readonly kind: "deadline-failed"; readonly cause: unknown }>;

export interface TeardownDeadline {
  readonly result: Promise<TeardownDeadlineResult>;
  cancel(): NodeTerminalHostError | null;
}

export function lateResultIssues(
  stage: NodeHostTeardownStage,
  value: unknown,
): readonly NodeHostTeardownIssue[] {
  if (stage === "probes") {
    const snapshot = parseProbeBrokerSnapshot(value);
    if (snapshot instanceof NodeTerminalHostError) {
      return Object.freeze([teardownIssue("probes", "failed", snapshot)]);
    }
    return probeCloseIssues(snapshot);
  }
  if (stage === "session") {
    try {
      const report = requireSessionCloseReport(value);
      return sessionCloseIssues(report);
    } catch (cause: unknown) {
      return Object.freeze([
        teardownIssue(
          "session",
          "failed",
          toHostError("late session teardown", cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
        ),
      ]);
    }
  }
  try {
    const result = requireHandleCloseResult(value);
    if (result.outcome === "closed") return Object.freeze([]);
    return Object.freeze([
      teardownIssue(
        "handle",
        "uncertain",
        new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_UNCERTAIN"),
      ),
    ]);
  } catch (cause: unknown) {
    return Object.freeze([
      teardownIssue(
        "handle",
        "failed",
        toHostError("late handle teardown", cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
      ),
    ]);
  }
}

export function teardownIssue(
  stage: NodeHostTeardownStage,
  outcome: NodeHostTeardownIssue["outcome"],
  error: NodeTerminalHostError,
): NodeHostTeardownIssue {
  return Object.freeze({ stage, outcome, error });
}

export function probeCloseIssues(snapshot: ProbeBrokerSnapshot): readonly NodeHostTeardownIssue[] {
  const terminallyClosed = snapshot.closed && snapshot.active === null && !snapshot.cleanupPending;
  if (!terminallyClosed) {
    const outcome = snapshot.cleanupState === "failed" ? "failed" : "uncertain";
    return Object.freeze([
      teardownIssue(
        "probes",
        outcome,
        new NodeTerminalHostError(
          outcome === "uncertain" ? "SYTUI_HOST_TEARDOWN_UNCERTAIN" : "SYTUI_HOST_TEARDOWN_FAILURE",
        ),
      ),
    ]);
  }
  if (snapshot.cleanupState === "clean") return Object.freeze([]);
  const outcome = snapshot.cleanupState === "uncertain" ? "uncertain" : "failed";
  return Object.freeze([
    teardownIssue(
      "probes",
      outcome,
      new NodeTerminalHostError(
        outcome === "uncertain" ? "SYTUI_HOST_TEARDOWN_UNCERTAIN" : "SYTUI_HOST_TEARDOWN_FAILURE",
      ),
    ),
  ]);
}

export function sessionCloseIssues(report: SessionCloseReport): readonly NodeHostTeardownIssue[] {
  const issues = report.errors.map(() =>
    teardownIssue("session", "failed", new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_FAILURE")),
  );
  const modeFailureReported = report.errors.some(
    (error) => error.code === "SYTUI_SESSION_RESTORE_FAILURE",
  );
  if (report.modeReport.errors.length > 0 && !modeFailureReported) {
    issues.push(
      ...report.modeReport.errors.map(() =>
        teardownIssue(
          "session",
          "failed",
          new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_FAILURE"),
        ),
      ),
    );
  }
  if (!writerIsTerminallyClosed(report.writer)) {
    issues.push(
      teardownIssue(
        "session",
        "uncertain",
        new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_UNCERTAIN"),
      ),
    );
  }
  return Object.freeze(issues);
}

function writerIsTerminallyClosed(writer: SessionCloseReport["writer"]): boolean {
  return (
    writer.state === "closed" &&
    writer.queuedTransactions === 0 &&
    writer.queuedBytes === 0 &&
    writer.activeTransactionId === null &&
    writer.activeAcceptedByteOffset === 0
  );
}

export function stepOutcome(
  issues: readonly NodeHostTeardownIssue[],
): NodeHostTeardownStep["outcome"] {
  if (issues.some((issue) => issue.outcome === "uncertain")) return "uncertain";
  return issues.length === 0 ? "completed" : "failed";
}

/** Errors only a write can raise: the close is unconfirmed because the output took nothing. */
const WRITE_ERRORS = /\b(?:EPIPE|ENOSPC|EDQUOT|EFBIG)\b/u;

function handleCloseError(value: NodeTerminalHandleCloseResult): NodeTerminalHostError {
  if (value.outcome !== "uncertain") {
    return new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_UNCERTAIN");
  }
  const failedWrite = WRITE_ERRORS.exec(value.reason)?.[0];
  if (failedWrite !== undefined) return outputFailure(failedWrite, value.reason);
  return new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_UNCERTAIN", {
    cause: new Error(value.reason),
  });
}

export function recordHandleStep(
  result: BoundedOperation<NodeTerminalHandleCloseResult>,
  steps: NodeHostTeardownStep[],
  issues: NodeHostTeardownIssue[],
  activeHandleRead: boolean,
): void {
  if (result.kind === "fulfilled") {
    if (result.value.outcome === "closed" && !activeHandleRead) {
      steps.push(Object.freeze({ stage: "handle", outcome: "completed" }));
      return;
    }
    steps.push(Object.freeze({ stage: "handle", outcome: "uncertain" }));
    issues.push(teardownIssue("handle", "uncertain", handleCloseError(result.value)));
    return;
  }
  if (result.kind === "timed-out") {
    steps.push(Object.freeze({ stage: "handle", outcome: "uncertain" }));
    issues.push(
      teardownIssue(
        "handle",
        "uncertain",
        new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_TIMEOUT"),
      ),
    );
    return;
  }
  steps.push(Object.freeze({ stage: "handle", outcome: "failed" }));
  issues.push(
    teardownIssue(
      "handle",
      "failed",
      toHostError("handle teardown", result.cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
    ),
  );
}

export function recordRejectedOrTimedOut<Value>(
  stage: NodeHostTeardownStage,
  result: Exclude<
    BoundedOperation<Value>,
    Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  >,
  steps: NodeHostTeardownStep[],
  issues: NodeHostTeardownIssue[],
): void {
  if (result.kind === "timed-out") {
    steps.push(Object.freeze({ stage, outcome: "uncertain" }));
    issues.push(
      teardownIssue(stage, "uncertain", new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_TIMEOUT")),
    );
    return;
  }
  steps.push(Object.freeze({ stage, outcome: "failed" }));
  issues.push(
    teardownIssue(
      stage,
      "failed",
      toHostError(`${stage} teardown`, result.cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
    ),
  );
}

export function closeOutcome(
  issues: readonly NodeHostTeardownIssue[],
): NodeHostCloseReport["outcome"] {
  if (issues.some((issue) => issue.outcome === "uncertain")) return "uncertain";
  return issues.length === 0 ? "closed" : "failed";
}

export function observeOperation<Value>(
  operation: () => Value | Promise<Value>,
): Promise<ObservedOperation<Value>> {
  try {
    return Promise.resolve(operation()).then(
      (value) => Object.freeze({ kind: "fulfilled" as const, value }),
      (cause: unknown) => Object.freeze({ kind: "rejected" as const, cause }),
    );
  } catch (cause: unknown) {
    return Promise.resolve(Object.freeze({ kind: "rejected" as const, cause }));
  }
}

export function openValidationError(cause: unknown): Error {
  if (cause instanceof NodeTerminalHostError || cause instanceof PlatformAdapterError) return cause;
  return toHostError("validate platform route", cause, "SYTUI_HOST_OPEN_FAILURE");
}
