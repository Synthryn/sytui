import type { InputParserEvent } from "./index.ts";
import { ModeLeaseError } from "./mode-lease.ts";
import { WriterError } from "./writer.ts";
import { isNativeUint8Array, nativeFailureMessage } from "./native-safe.ts";
import type { SessionOutput, SessionRuntime } from "./session-receipt.ts";

export type TerminalSessionErrorCode =
  | "SYTUI_SESSION_INVALID_STATE"
  | "SYTUI_SESSION_OPEN_FAILURE"
  | "SYTUI_SESSION_WRITE_FAILURE"
  | "SYTUI_SESSION_RECOVERY_REQUIRED"
  | "SYTUI_SESSION_ROUTE_MISMATCH"
  | "SYTUI_SESSION_RESTORE_FAILURE"
  | "SYTUI_SESSION_CLOSED";

export class TerminalSessionError extends Error {
  readonly code: TerminalSessionErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: TerminalSessionErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "TerminalSessionError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export function validateSurfaceId(value: string): string {
  if (value.length === 0 || value.length > 128) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "a bounded non-empty surface ID",
      "invalid surface ID",
      "provide a surface ID of at most 128 characters",
    );
  }
  return value;
}

export function validateRouteGeneration(value: string): string {
  if (value.length === 0 || value.length > 64) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_ROUTE_MISMATCH",
      "a bounded non-empty route generation",
      "invalid route generation",
      "provide a route generation of at most 64 characters",
    );
  }
  return value;
}

export function validateOutput(output: unknown): asserts output is SessionOutput {
  if (!isRecord(output)) {
    throw malformedOutputError();
  }
  if (
    typeof output.transactionId !== "string" ||
    typeof output.targetFrameId !== "string" ||
    output.transactionId.length === 0 ||
    output.targetFrameId.length === 0
  ) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_WRITE_FAILURE",
      "bounded transaction and target frame IDs",
      "missing output identity",
      "provide non-empty output identities",
    );
  }
  if (
    !isNativeUint8Array(output.bytes) ||
    typeof output.completeFrame !== "boolean" ||
    (output.routeGeneration !== undefined && typeof output.routeGeneration !== "string") ||
    (output.recoveryBytes !== undefined && !isNativeUint8Array(output.recoveryBytes))
  ) {
    throw malformedOutputError();
  }
}

export function malformedOutputError(): TerminalSessionError {
  return new TerminalSessionError(
    "SYTUI_SESSION_WRITE_FAILURE",
    "a typed terminal output payload",
    "malformed output payload",
    "provide output bytes and frame metadata with the declared types",
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function hasEvent(
  events: readonly InputParserEvent[],
  type: InputParserEvent["type"],
): boolean {
  return events.some((event) => event.type === type);
}

export function assertInteractive(runtime: SessionRuntime): void {
  if (runtime.state === "closed") {
    throw new TerminalSessionError(
      "SYTUI_SESSION_CLOSED",
      "an open terminal session",
      "closed session",
      "create a new terminal session",
    );
  }
  if (runtime.state !== "active") {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "an active terminal session",
      runtime.state,
      "open or resume the session before using terminal input",
    );
  }
}

export function assertOutputState(runtime: SessionRuntime): void {
  if (runtime.state === "closed") {
    throw new TerminalSessionError(
      "SYTUI_SESSION_CLOSED",
      "an open terminal session",
      "closed session",
      "create a new terminal session",
    );
  }
  if (
    runtime.state === "failed" ||
    runtime.state === "closing" ||
    runtime.state === "new" ||
    runtime.state === "suspended"
  ) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "an active or recovering terminal session",
      runtime.state,
      "open a healthy session before submitting output",
    );
  }
}

export function assertRoute(runtime: SessionRuntime, routeGeneration: string): void {
  if (routeGeneration !== runtime.routeGeneration.value) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_ROUTE_MISMATCH",
      runtime.routeGeneration.value,
      routeGeneration,
      "drop stale bytes and relabel input for the current route",
    );
  }
}

export function toSessionError(cause: unknown, operation: string): TerminalSessionError {
  try {
    if (cause instanceof TerminalSessionError) return cause;
    if (cause instanceof WriterError) {
      return new TerminalSessionError(
        "SYTUI_SESSION_WRITE_FAILURE",
        cause.expected,
        cause.received,
        cause.remedy,
      );
    }
    if (cause instanceof ModeLeaseError) {
      return new TerminalSessionError(
        operation === "restore" ? "SYTUI_SESSION_RESTORE_FAILURE" : "SYTUI_SESSION_OPEN_FAILURE",
        cause.expected,
        cause.received,
        cause.remedy,
      );
    }
  } catch {
    // Native failures can be hostile values with throwing prototype traps.
  }
  return genericSessionError(cause, operation);
}

function genericSessionError(cause: unknown, operation: string): TerminalSessionError {
  return new TerminalSessionError(
    operation === "restore" || operation === "close writer"
      ? "SYTUI_SESSION_RESTORE_FAILURE"
      : operation === "open"
        ? "SYTUI_SESSION_OPEN_FAILURE"
        : "SYTUI_SESSION_WRITE_FAILURE",
    "successful session " + operation,
    nativeFailureMessage(cause, "unknown session failure"),
    "inspect the typed failure and create a fresh terminal route",
  );
}
