import type {
  SytuiApp,
  SytuiCloseIssue,
  SytuiCloseReport,
  SytuiCloseStep,
  SytuiInteractionDispatchResult,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
} from "./index.ts";
import { adaptPublicFailure } from "./error-boundary.ts";
import { adaptOptionalKeySequenceProgress } from "./key-sequence-boundary.ts";
import { isTerminatingRunSignal, PUBLIC_RUN_SIGNAL_VALUES } from "./run-signal-boundary.ts";
import {
  adaptInputEvent,
  adaptInteractionReceipt,
  adaptViewport,
} from "./receipt-boundary-consumption.ts";
import { adaptInteractionError } from "./receipt-boundary-errors.ts";
import {
  adaptPublicArray,
  nullableAdapt,
  nullableNodeId,
  nullableString,
  nullableTimestamp,
  nonNegativeInteger,
  optionalField,
  readRecord,
  requiredBoolean,
  requiredEnum,
  requiredField,
} from "./receipt-boundary-validation.ts";

type PublicAppSnapshot = SytuiApp<never>["snapshot"];
type PublicInteractionSnapshot = SytuiApp<never>["interaction"]["snapshot"];
type PublicInteractionFocusResult = ReturnType<SytuiApp<never>["interaction"]["focus"]>;

export function adaptAppSnapshot(value: unknown): PublicAppSnapshot {
  const snapshot = readRecord(value, "app snapshot");
  return Object.freeze({
    frameId: nullableString(requiredField(snapshot, "frameId"), "frameId"),
    framesWritten: nonNegativeInteger(requiredField(snapshot, "framesWritten"), "framesWritten"),
    inputEvents: nonNegativeInteger(requiredField(snapshot, "inputEvents"), "inputEvents"),
    state: requiredEnum(
      requiredField(snapshot, "state"),
      ["active", "closed", "closing", "failed", "new", "opening"] as const,
      "app state",
    ),
  });
}

export function adaptInteractionSnapshot(value: unknown): PublicInteractionSnapshot {
  const snapshot = readRecord(value, "interaction snapshot");
  return Object.freeze({
    focusedNodeId: nullableNodeId(requiredField(snapshot, "focusedNodeId"), "focused node id"),
    terminalFocused: requiredBoolean(
      requiredField(snapshot, "terminalFocused"),
      "terminal focused",
    ),
    viewport: adaptViewport(requiredField(snapshot, "viewport")),
    keySequence: adaptOptionalKeySequenceProgress(optionalField(snapshot, "compositeKey")),
  });
}

export function adaptInteractionDispatchResult(value: unknown): SytuiInteractionDispatchResult {
  const result = readRecord(value, "interaction result");
  const ok = requiredBoolean(requiredField(result, "ok"), "interaction result status");
  if (ok) {
    return Object.freeze({
      ok: true,
      value: adaptInteractionReceipt(requiredField(result, "value")),
    });
  }
  return Object.freeze({
    ok: false,
    error: adaptInteractionError(requiredField(result, "error")),
  });
}

export function adaptInteractionFocusResult(value: unknown): PublicInteractionFocusResult {
  const result = readRecord(value, "interaction focus result");
  if (requiredBoolean(requiredField(result, "ok"), "interaction focus status")) {
    return Object.freeze({
      ok: true,
      value: nullableNodeId(requiredField(result, "value"), "focused node id"),
    });
  }
  return Object.freeze({
    ok: false,
    error: adaptInteractionError(requiredField(result, "error")),
  });
}

export function adaptRunReceipt(value: unknown): SytuiRunReceipt {
  const receipt = readRecord(value, "run receipt");
  const outcome = requiredEnum(
    requiredField(receipt, "outcome"),
    ["closed", "eof", "terminated", "unavailable"] as const,
    "run outcome",
  );
  const signal = requiredEnum(
    requiredField(receipt, "signal"),
    PUBLIC_RUN_SIGNAL_VALUES,
    "run signal",
  );
  if (outcome === "terminated" && !isTerminatingRunSignal(signal)) {
    throw new TypeError("terminated run must include a termination signal");
  }
  if (outcome !== "terminated" && isTerminatingRunSignal(signal)) {
    throw new TypeError("termination signal requires a terminated run");
  }
  return Object.freeze({
    close: adaptCloseReport(requiredField(receipt, "close")),
    error: adaptPublicFailure(requiredField(receipt, "error")),
    framesWritten: nonNegativeInteger(requiredField(receipt, "framesWritten"), "frames written"),
    inputEvents: nonNegativeInteger(requiredField(receipt, "inputEvents"), "input events"),
    outcome,
    signal,
    steps: nonNegativeInteger(requiredField(receipt, "steps"), "run steps"),
  });
}

export function adaptStepReceipt(value: unknown): SytuiStepReceipt {
  const receipt = readRecord(value, "step receipt");
  const input = readRecord(requiredField(receipt, "input"), "input receipt");
  return Object.freeze({
    input: Object.freeze({
      error: adaptPublicFailure(requiredField(input, "error")),
      events: adaptPublicArray(requiredField(input, "events"), adaptInputEvent, "input events"),
      outcome: requiredEnum(
        requiredField(input, "outcome"),
        ["eof", "events", "unavailable"] as const,
        "input outcome",
      ),
    }),
    output: nullableAdapt(requiredField(receipt, "output"), adaptWriteReceipt),
    events: adaptPublicArray(requiredField(receipt, "events"), adaptInteractionReceipt, "events"),
    outcome: requiredEnum(
      requiredField(receipt, "outcome"),
      ["eof", "events", "unavailable"] as const,
      "step outcome",
    ),
  });
}

export function adaptCloseReport(value: unknown): SytuiCloseReport {
  const report = readRecord(value, "close report");
  return Object.freeze({
    issues: adaptPublicArray(requiredField(report, "issues"), adaptCloseIssue, "close issues"),
    steps: adaptPublicArray(requiredField(report, "steps"), adaptCloseStep, "close steps"),
    finishedAtMs: nullableTimestamp(requiredField(report, "finishedAtMs"), "finished time"),
    outcome: requiredEnum(
      requiredField(report, "outcome"),
      ["closed", "failed", "uncertain"] as const,
      "close outcome",
    ),
    startedAtMs: nullableTimestamp(requiredField(report, "startedAtMs"), "started time"),
  });
}

export function adaptWriteReceipt(value: unknown): SytuiWriteReceipt {
  const receipt = readRecord(value, "write receipt");
  return Object.freeze({
    probeError: adaptPublicFailure(requiredField(receipt, "probeError")),
    probeReadiness: requiredEnum(
      requiredField(receipt, "probeReadiness"),
      ["failed", "not-requested", "quarantined", "ready"] as const,
      "probe readiness",
    ),
  });
}

function adaptCloseIssue(value: unknown): SytuiCloseIssue {
  const issue = readRecord(value, "close issue");
  return Object.freeze({
    error: adaptPublicFailure(requiredField(issue, "error")),
    outcome: requiredEnum(
      requiredField(issue, "outcome"),
      ["failed", "uncertain"] as const,
      "issue outcome",
    ),
    stage: requiredEnum(
      requiredField(issue, "stage"),
      ["handle", "probes", "session"] as const,
      "issue stage",
    ),
  });
}

function adaptCloseStep(value: unknown): SytuiCloseStep {
  const step = readRecord(value, "close step");
  return Object.freeze({
    outcome: requiredEnum(
      requiredField(step, "outcome"),
      ["completed", "failed", "skipped", "uncertain"] as const,
      "close step outcome",
    ),
    stage: requiredEnum(
      requiredField(step, "stage"),
      ["handle", "probes", "session"] as const,
      "close step stage",
    ),
  });
}
