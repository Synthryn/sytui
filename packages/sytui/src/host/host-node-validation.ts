import { types as nodeTypes } from "node:util";

import {
  validateContractValue,
  isContractIdentifier,
  type CapabilityEvidenceRecord,
  type CapabilitySnapshot,
  type RouteEvidence,
  type TerminalTransaction,
} from "../spec/index.ts";

import type { CapabilityLedgerSnapshot } from "./capability.ts";
import { ModeLeaseError } from "./mode-lease.ts";
import {
  MAX_PROBE_TIMEOUT_MS,
  type ActiveProbeSnapshot,
  type ProbeBrokerSnapshot,
} from "./probe-contracts.ts";
import {
  PlatformAdapterError,
  type PlatformAdapter,
  type PlatformAdapterAccepted,
  type PlatformRouteConfiguration,
} from "./platform-adapter.ts";
import {
  TerminalSessionError,
  type SessionCloseReport,
  type TerminalSessionSnapshot,
} from "./session.ts";
import {
  HANDLE_CLOSE_UNCONFIRMED,
  HANDLE_OPEN_REFUSAL,
  HANDLE_READ_UNAVAILABLE,
  MAX_ACTIVE_PROBE_REPLIES,
  MAX_MODE_RESTORE_RECORDS,
  MAX_SESSION_CLOSE_ERRORS,
  MAX_TEARDOWN_TIMEOUT_MS,
  type NodeHostReadReceipt,
  type NodeHostTeardownTimer,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHandleReadResult,
  NodeTerminalHostError,
  type NodeTerminalHostErrorCode,
  type NodeTerminalHostState,
} from "./host-node-contracts.ts";
import {
  hasExactOwnDataProperties,
  isPromiseLike,
  isNonProxyRecord,
} from "./host-node-validation-primitives.ts";
import { isCanonicalUint64, isPositiveCount, isSafeCount } from "../runtime/guards.ts";

export function assertActiveHost(state: NodeTerminalHostState): void {
  if (state !== "active") {
    throw new NodeTerminalHostError("SYTUI_HOST_INVALID_STATE");
  }
}

export function requireHandleOpenResult(value: unknown): NodeTerminalHandleOpenResult {
  if (!isNonProxyRecord(value)) throw invalidHandleResult("open");
  if (hasExactOwnDataProperties(value, ["outcome"]) && value.outcome === "opened") {
    return Object.freeze({ outcome: "opened" });
  }
  if (
    hasExactOwnDataProperties(value, ["outcome", "reason"]) &&
    value.outcome === "refused" &&
    typeof value.reason === "string"
  ) {
    return Object.freeze({ outcome: "refused", reason: HANDLE_OPEN_REFUSAL });
  }
  throw invalidHandleResult("open");
}

export function requireHandleReadResult(value: unknown): NodeTerminalHandleReadResult {
  if (!isNonProxyRecord(value)) throw invalidHandleResult("read");
  if (
    hasExactOwnDataProperties(value, ["input", "outcome"]) &&
    value.outcome === "input" &&
    (typeof value.input === "string" || value.input instanceof Uint8Array)
  ) {
    return Object.freeze({ outcome: "input", input: value.input });
  }
  if (
    hasExactOwnDataProperties(value, ["columns", "outcome", "rows"]) &&
    value.outcome === "resize" &&
    isPositiveCount(value.columns) &&
    isPositiveCount(value.rows)
  ) {
    return Object.freeze({ outcome: "resize", columns: value.columns, rows: value.rows });
  }
  if (hasExactOwnDataProperties(value, ["outcome"]) && value.outcome === "eof") {
    return Object.freeze({ outcome: "eof" });
  }
  if (
    hasExactOwnDataProperties(value, ["outcome", "reason"]) &&
    value.outcome === "unavailable" &&
    typeof value.reason === "string"
  ) {
    return Object.freeze({ outcome: "unavailable", reason: HANDLE_READ_UNAVAILABLE });
  }
  throw invalidHandleResult("read");
}

export function requireHandleCloseResult(value: unknown): NodeTerminalHandleCloseResult {
  if (!isNonProxyRecord(value)) throw invalidHandleResult("close", "SYTUI_HOST_TEARDOWN_FAILURE");
  if (hasExactOwnDataProperties(value, ["outcome"]) && value.outcome === "closed") {
    return Object.freeze({ outcome: "closed" });
  }
  if (
    hasExactOwnDataProperties(value, ["outcome", "reason"]) &&
    value.outcome === "uncertain" &&
    typeof value.reason === "string"
  ) {
    // Only the system error name is kept: the rest of the reason is the handle's own text.
    const code = /\bE[A-Z]{2,}\b/u.exec(value.reason)?.[0];
    return Object.freeze({
      outcome: "uncertain",
      reason:
        code === undefined
          ? HANDLE_CLOSE_UNCONFIRMED
          : `${HANDLE_CLOSE_UNCONFIRMED}: a terminal operation failed with ${code}`,
    });
  }
  throw invalidHandleResult("close", "SYTUI_HOST_TEARDOWN_FAILURE");
}

function invalidHandleResult(
  operation: "close" | "open" | "read",
  code: NodeTerminalHostErrorCode = "SYTUI_HOST_HANDLE_FAILURE",
): NodeTerminalHostError {
  return new NodeTerminalHostError(code);
}

export function requireTeardownTimer(value: unknown): NodeHostTeardownTimer {
  if (
    !isNonProxyRecord(value) ||
    !isPromiseLike(value.expired) ||
    typeof value.cancel !== "function"
  ) {
    throw new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_FAILURE");
  }
  const timer = value;
  const cancel = value.cancel;
  return Object.freeze({
    expired: Promise.resolve(value.expired).then(() => undefined),
    cancel: () => {
      Reflect.apply(cancel, timer, []);
    },
  });
}

export function requireSessionCloseReport(value: unknown): SessionCloseReport {
  const validation = validateSessionCloseReport(value);
  if (validation.kind !== "accepted") {
    throw new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_FAILURE");
  }
  return validation.value;
}

export function parseProbeBrokerSnapshot(
  value: unknown,
): ProbeBrokerSnapshot | NodeTerminalHostError {
  if (isProbeBrokerSnapshot(value)) return value;
  return new NodeTerminalHostError("SYTUI_HOST_TEARDOWN_FAILURE");
}

type SessionCloseReportValidation =
  | Readonly<{ readonly kind: "accepted"; readonly value: SessionCloseReport }>
  | Readonly<{ readonly kind: "invalid" | "overflow" }>;

function validateSessionCloseReport(value: unknown): SessionCloseReportValidation {
  if (
    !isNonProxyRecord(value) ||
    !hasExactOwnDataProperties(value, ["errors", "modeReport", "state", "writer"]) ||
    value.state !== "closed" ||
    !isNonProxyRecord(value.modeReport) ||
    !hasExactOwnDataProperties(value.modeReport, ["errors", "restored"]) ||
    !isNonProxyRecord(value.writer) ||
    !hasExactOwnDataProperties(value.writer, [
      "activeAcceptedByteOffset",
      "activeTransactionId",
      "queuedBytes",
      "queuedTransactions",
      "state",
    ])
  ) {
    return Object.freeze({ kind: "invalid" });
  }
  const sessionErrors = readClosedArray(value.errors, MAX_SESSION_CLOSE_ERRORS);
  const modeErrors = readClosedArray(value.modeReport.errors, MAX_SESSION_CLOSE_ERRORS);
  const restored = readClosedArray(value.modeReport.restored, MAX_MODE_RESTORE_RECORDS);
  if (
    sessionErrors.kind === "overflow" ||
    modeErrors.kind === "overflow" ||
    restored.kind === "overflow"
  ) {
    return Object.freeze({ kind: "overflow" });
  }
  if (
    sessionErrors.kind !== "accepted" ||
    modeErrors.kind !== "accepted" ||
    restored.kind !== "accepted"
  ) {
    return Object.freeze({ kind: "invalid" });
  }
  const acceptedSessionErrors = readEvery(sessionErrors.values, isTerminalSessionError);
  const acceptedModeErrors = readEvery(modeErrors.values, isModeLeaseError);
  const acceptedRestoreRecords = readEvery(restored.values, isTerminalModeRestoreRecord);
  if (
    acceptedSessionErrors === null ||
    acceptedModeErrors === null ||
    acceptedRestoreRecords === null
  ) {
    return Object.freeze({ kind: "invalid" });
  }
  if (
    !(
      isWriterState(value.writer.state) &&
      isSafeCount(value.writer.queuedTransactions) &&
      isSafeCount(value.writer.queuedBytes) &&
      (value.writer.activeTransactionId === null ||
        isBoundedString(value.writer.activeTransactionId, 128)) &&
      isSafeCount(value.writer.activeAcceptedByteOffset)
    )
  ) {
    return Object.freeze({ kind: "invalid" });
  }
  return Object.freeze({
    kind: "accepted",
    value: Object.freeze({
      state: "closed",
      modeReport: Object.freeze({
        errors: acceptedModeErrors,
        restored: acceptedRestoreRecords,
      }),
      writer: Object.freeze({
        state: value.writer.state,
        queuedTransactions: value.writer.queuedTransactions,
        queuedBytes: value.writer.queuedBytes,
        activeTransactionId: value.writer.activeTransactionId,
        activeAcceptedByteOffset: value.writer.activeAcceptedByteOffset,
      }),
      errors: acceptedSessionErrors,
    }),
  });
}

function isProbeBrokerSnapshot(value: unknown): value is ProbeBrokerSnapshot {
  return (
    isNonProxyRecord(value) &&
    hasExactOwnDataProperties(value, [
      "active",
      "cleanupPending",
      "cleanupState",
      "closed",
      "epoch",
      "firstUsableFrame",
      "quarantinedReplies",
      "route",
      "routeGeneration",
    ]) &&
    isContractIdentifier(value.route) &&
    isCanonicalUint64(value.routeGeneration) &&
    isCanonicalUint64(value.epoch) &&
    typeof value.firstUsableFrame === "boolean" &&
    (value.active === null ||
      isActiveProbeSnapshot(value.active, value.routeGeneration, value.epoch)) &&
    isSafeCount(value.quarantinedReplies) &&
    typeof value.cleanupPending === "boolean" &&
    (value.cleanupState === "clean" ||
      value.cleanupState === "failed" ||
      value.cleanupState === "uncertain") &&
    typeof value.closed === "boolean"
  );
}

function isActiveProbeSnapshot(
  value: unknown,
  routeGeneration: string,
  epoch: string,
): value is ActiveProbeSnapshot {
  if (
    !isNonProxyRecord(value) ||
    !hasExactOwnDataProperties(value, [
      "deadlineMs",
      "epoch",
      "feature",
      "leaseId",
      "maxReplies",
      "phase",
      "probeId",
      "replyCount",
      "routeGeneration",
      "startedAtMs",
    ])
  ) {
    return false;
  }
  return (
    isContractIdentifier(value.probeId) &&
    isContractIdentifier(value.feature) &&
    isContractIdentifier(value.leaseId) &&
    isCanonicalUint64(value.routeGeneration) &&
    value.routeGeneration === routeGeneration &&
    isCanonicalUint64(value.epoch) &&
    value.epoch === epoch &&
    isSafeCount(value.startedAtMs) &&
    isSafeCount(value.deadlineMs) &&
    value.deadlineMs >= value.startedAtMs &&
    value.deadlineMs - value.startedAtMs <= MAX_PROBE_TIMEOUT_MS &&
    isSafeCount(value.replyCount) &&
    isPositiveCount(value.maxReplies) &&
    value.maxReplies <= MAX_ACTIVE_PROBE_REPLIES &&
    value.replyCount <= value.maxReplies &&
    (value.phase === "waiting" || (value.phase === "sending" && value.replyCount === 0))
  );
}

function isTerminalSessionError(value: unknown): value is TerminalSessionError {
  return !nodeTypes.isProxy(value) && value instanceof TerminalSessionError;
}

function isModeLeaseError(value: unknown): value is ModeLeaseError {
  return !nodeTypes.isProxy(value) && value instanceof ModeLeaseError;
}

function readEvery<Item>(
  values: readonly unknown[],
  isItem: (value: unknown) => value is Item,
): readonly Item[] | null {
  return values.every(isItem) ? Object.freeze([...values]) : null;
}

function isTerminalModeRestoreRecord(
  value: unknown,
): value is SessionCloseReport["modeReport"]["restored"][number] {
  return (
    isNonProxyRecord(value) &&
    hasExactOwnDataProperties(value, [
      "count",
      "mode",
      "priorState",
      "state",
      "surfaceId",
      "surfaceKind",
      "targetState",
    ]) &&
    isTerminalMode(value.mode) &&
    isBoundedString(value.surfaceId, 128) &&
    isModeSurfaceKind(value.surfaceKind) &&
    value.count === 0 &&
    isModePriorState(value.priorState) &&
    value.targetState === "enabled" &&
    value.state === "released"
  );
}

function isTerminalMode(value: unknown): boolean {
  return (
    value === "alternate-screen" ||
    value === "bracketed-paste" ||
    value === "cursor" ||
    value === "focus" ||
    value === "mouse" ||
    value === "raw"
  );
}

function isModeSurfaceKind(value: unknown): boolean {
  return value === "fixed" || value === "fullscreen" || value === "inline";
}

function isModePriorState(value: unknown): boolean {
  return value === "disabled" || value === "enabled" || value === "unknown";
}

function isWriterState(value: unknown): value is SessionCloseReport["writer"]["state"] {
  return (
    value === "backpressure" ||
    value === "closed" ||
    value === "desynchronized" ||
    value === "failed" ||
    value === "idle" ||
    value === "suspended" ||
    value === "writing"
  );
}

function hostRouteIsCurrent(
  accepted: PlatformAdapterAccepted,
  session: TerminalSessionSnapshot,
  capabilities: CapabilityLedgerSnapshot,
  probes: ProbeBrokerSnapshot,
): boolean {
  return (
    session.routeGeneration === accepted.route.routeGeneration &&
    capabilities.route === accepted.route.routeId &&
    capabilities.routeGeneration === accepted.route.routeGeneration &&
    probes.route === accepted.route.routeId &&
    probes.routeGeneration === accepted.route.routeGeneration
  );
}

export function validateHostRoute(
  adapter: PlatformAdapter,
  route: PlatformRouteConfiguration,
  session: TerminalSessionSnapshot,
  capabilities: CapabilityLedgerSnapshot,
  probes: ProbeBrokerSnapshot,
): PlatformAdapterAccepted {
  const validated = adapter.validate(route);
  if (validated.outcome === "refused") throw validated.error;
  const accepted = validated.value;
  if (
    accepted.kind !== adapter.kind ||
    accepted.kind !== route.kind ||
    session.routeGeneration !== accepted.route.routeGeneration ||
    capabilities.route !== accepted.route.routeId ||
    capabilities.routeGeneration !== accepted.route.routeGeneration ||
    probes.route !== accepted.route.routeId ||
    probes.routeGeneration !== accepted.route.routeGeneration
  ) {
    throw new NodeTerminalHostError("SYTUI_HOST_ROUTE_MISMATCH");
  }
  return accepted;
}

function sameRouteEvidence(left: RouteEvidence, right: RouteEvidence): boolean {
  return (
    left.routeId === right.routeId &&
    left.routeGeneration === right.routeGeneration &&
    left.observedAt === right.observedAt &&
    left.topology.length === right.topology.length &&
    left.topology.every((hop, index) => {
      const other = right.topology[index];
      return (
        other !== undefined &&
        hop.kind === other.kind &&
        hop.name === other.name &&
        hop.version === other.version &&
        hop.configurationHash === other.configurationHash
      );
    })
  );
}

function sameCapabilitySnapshot(left: CapabilitySnapshot, right: CapabilitySnapshot): boolean {
  return (
    left.routeGeneration === right.routeGeneration &&
    left.evidence.length === right.evidence.length &&
    left.evidence.every((record) =>
      right.evidence.some((candidate) => sameCapabilityEvidence(record, candidate)),
    )
  );
}

/**
 * A transaction that `writesNothing` only names a frame the native session draws, in bytes that are
 * admitted on their own: a stop or a resize meanwhile makes neither it nor the frame invalid.
 */
export function assertValidTerminalTransaction(
  transaction: TerminalTransaction,
  context: Readonly<{
    readonly accepted: PlatformAdapterAccepted | null;
    readonly capabilities: CapabilityLedgerSnapshot;
    readonly probes: ProbeBrokerSnapshot;
    readonly session: TerminalSessionSnapshot;
  }>,
  writesNothing = false,
): void {
  const validation = validateContractValue("TerminalTransaction", transaction);
  if (
    !validation.ok ||
    transaction.outcome !== "pending" ||
    transaction.writerState !== "idle" ||
    transaction.acceptedByteOffset !== 0 ||
    transaction.recoveryState !== "none"
  ) {
    throw new NodeTerminalHostError("SYTUI_HOST_TRANSACTION_INVALID");
  }
  if (
    context.accepted === null ||
    !hostRouteIsCurrent(context.accepted, context.session, context.capabilities, context.probes)
  ) {
    throw new NodeTerminalHostError("SYTUI_HOST_ROUTE_MISMATCH");
  }
  if (!sameRouteEvidence(transaction.routeEvidence, context.accepted.route)) {
    throw new NodeTerminalHostError("SYTUI_HOST_ROUTE_MISMATCH");
  }
  if (!sameCapabilitySnapshot(transaction.capabilitySnapshot, context.capabilities.capabilities)) {
    throw new NodeTerminalHostError("SYTUI_HOST_TRANSACTION_INVALID");
  }
  if (writesNothing) return;
  if (transaction.modeEpoch !== context.session.mode.epoch) {
    throw new NodeTerminalHostError("SYTUI_HOST_TRANSACTION_INVALID");
  }
  if (
    (context.session.recoveryState === "full-frame-required" &&
      transaction.baselineFrameId !== null) ||
    (transaction.baselineFrameId !== null &&
      transaction.baselineFrameId !== context.session.baselineFrameId)
  ) {
    throw new NodeTerminalHostError("SYTUI_HOST_TRANSACTION_INVALID");
  }
}

function sameCapabilityEvidence(
  left: CapabilityEvidenceRecord,
  right: CapabilityEvidenceRecord,
): boolean {
  return (
    left.feature === right.feature &&
    left.state === right.state &&
    left.source === right.source &&
    left.routeGeneration === right.routeGeneration &&
    left.recognition === right.recognition &&
    left.conflict === right.conflict
  );
}

export function validateTeardownTimeout(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TEARDOWN_TIMEOUT_MS) {
    throw new NodeTerminalHostError("SYTUI_HOST_INVALID_STATE");
  }
  return value;
}

export function unavailableReceipt(error: NodeTerminalHostError): NodeHostReadReceipt {
  return Object.freeze({ outcome: "unavailable", events: Object.freeze([]), error });
}

export function toHostError(
  operation: string,
  cause: unknown,
  code: NodeTerminalHostErrorCode = "SYTUI_HOST_HANDLE_FAILURE",
): NodeTerminalHostError {
  if (cause instanceof NodeTerminalHostError) return cause;
  if (cause instanceof TerminalSessionError) {
    return new NodeTerminalHostError(code, { cause });
  }
  if (cause instanceof PlatformAdapterError) {
    return new NodeTerminalHostError(code, { cause });
  }
  return new NodeTerminalHostError(code, { cause });
}

type ClosedArrayRead =
  | Readonly<{ readonly kind: "accepted"; readonly values: readonly unknown[] }>
  | Readonly<{ readonly kind: "invalid" | "overflow" }>;

function readClosedArray(value: unknown, maximumLength: number): ClosedArrayRead {
  if (nodeTypes.isProxy(value) || !Array.isArray(value)) {
    return Object.freeze({ kind: "invalid" });
  }
  if (Object.getPrototypeOf(value) !== Array.prototype) return Object.freeze({ kind: "invalid" });
  const { length } = value;
  if (length > maximumLength) return Object.freeze({ kind: "overflow" });
  if (Reflect.ownKeys(value).length !== length + 1) return Object.freeze({ kind: "invalid" });
  const values: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, `${index}`);
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      return Object.freeze({ kind: "invalid" });
    }
    values.push(descriptor.value);
  }
  return Object.freeze({ kind: "accepted", values: Object.freeze(values) });
}

function isBoundedString(value: unknown, maximumLength: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximumLength;
}

export function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}
