import { describeCause } from "./app-support.ts";

export const APP_ERROR_CAUSES = new WeakMap<TerminalAppError, unknown>();
const OWNED_TERMINAL_APP_ERRORS = new WeakSet<object>();
export const LIFECYCLE_CANCELLATIONS = new WeakSet<TerminalAppError>();
export const REQUESTED_CLOSE_CANCELLATIONS = new WeakSet<TerminalAppError>();

export type TerminalAppErrorCode =
  | "SYTUI_APP_ENCODE_FAILURE"
  | "SYTUI_APP_ARTIFACT_FAILURE"
  | "SYTUI_APP_INPUT_FAILURE"
  | "SYTUI_APP_INVALID_STATE"
  | "SYTUI_APP_RENDER_FAILURE"
  | "SYTUI_APP_WRITE_FAILURE";

export class TerminalAppError extends Error {
  readonly code: TerminalAppErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(
    code: TerminalAppErrorCode,
    expected: string,
    received: string,
    remedy: string,
    options?: ErrorOptions,
  ) {
    super(`${code}: ${received}`, options);
    this.name = "TerminalAppError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
    OWNED_TERMINAL_APP_ERRORS.add(this);
  }
}

/** Identify errors constructed by this host module, not prototype lookalikes. */
export function isOwnedTerminalAppError(value: unknown): value is TerminalAppError {
  return typeof value === "object" && value !== null && OWNED_TERMINAL_APP_ERRORS.has(value);
}

export function toAppError(operation: string, cause: unknown): TerminalAppError {
  if (cause instanceof TerminalAppError) return cause;
  const error = new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    `a successful ${operation} operation`,
    describeCause(cause),
    "repair the terminal app boundary and run it again",
  );
  error.cause = cause;
  APP_ERROR_CAUSES.set(error, cause);
  return error;
}

export function isRequestedCloseCancellation(cause: unknown): boolean {
  if (!(cause instanceof TerminalAppError)) return false;
  if (REQUESTED_CLOSE_CANCELLATIONS.has(cause)) return true;
  const nested = APP_ERROR_CAUSES.get(cause);
  return nested !== undefined && isRequestedCloseCancellation(nested);
}

export function isLifecycleCancellation(cause: unknown): cause is TerminalAppError {
  return cause instanceof TerminalAppError && LIFECYCLE_CANCELLATIONS.has(cause);
}
