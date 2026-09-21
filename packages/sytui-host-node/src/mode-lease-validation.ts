import { ModeLeaseError, type ModeLeaseRequest, type TerminalMode } from "./mode-lease-types.ts";
import type { ModeLeaseOwnership } from "./mode-lease-ownership.ts";

export function validateOptions(
  options: Readonly<{
    readonly maxLeases?: number;
    readonly maxSurfaceEntries?: number;
  }>,
): { readonly maxLeases: number; readonly maxSurfaceEntries: number } {
  const maxLeases = options.maxLeases ?? 32;
  const maxSurfaceEntries = options.maxSurfaceEntries ?? 256;
  if (!Number.isSafeInteger(maxLeases) || maxLeases <= 0) {
    throw new ModeLeaseError(
      "SYTUI_MODE_LIMIT_EXCEEDED",
      "a positive safe lease limit",
      `${maxLeases}`,
      "configure a positive maximum lease count",
    );
  }
  if (!Number.isSafeInteger(maxSurfaceEntries) || maxSurfaceEntries <= 0) {
    throw new ModeLeaseError(
      "SYTUI_MODE_LIMIT_EXCEEDED",
      "a positive safe surface-entry limit",
      `${maxSurfaceEntries}`,
      "configure a positive maximum surface-entry count",
    );
  }
  return { maxLeases, maxSurfaceEntries };
}

export function closedModeError(received: string): ModeLeaseError {
  return new ModeLeaseError(
    "SYTUI_MODE_CLOSED",
    "an open mode manager",
    received,
    "create a new terminal session",
  );
}

export function pendingModeOperationError(): ModeLeaseError {
  return new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    "an idle mode manager",
    "an asynchronous mode operation is pending",
    "await the pending mode operation before using the synchronous boundary",
  );
}

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if (typeof value !== "object" || value === null) return false;
  try {
    const then = (value as { readonly then?: unknown }).then;
    return typeof then === "function";
  } catch {
    return false;
  }
}

export function validateRequest(mode: TerminalMode, request: ModeLeaseRequest): void {
  if (request.surfaceId.length === 0 || request.surfaceId.length > 128) {
    throw new ModeLeaseError(
      "SYTUI_MODE_INVALID_SURFACE",
      "a bounded non-empty surface ID",
      "invalid surface ID",
      "provide a surface ID of at most 128 characters",
    );
  }
  if (mode === "alternate-screen" && request.surfaceKind !== "fullscreen") {
    throw new ModeLeaseError(
      "SYTUI_MODE_INVALID_SURFACE",
      "alternate screen owned by a fullscreen surface",
      request.surfaceKind,
      "use a fullscreen surface or keep the surface inline",
    );
  }
}

export function toModeError(cause: unknown, operation: string, mode: TerminalMode): ModeLeaseError {
  if (cause instanceof ModeLeaseError) return cause;
  return new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    `a successful mode ${operation}`,
    cause instanceof Error ? `${mode}: ${cause.message}` : `${mode}: unknown controller failure`,
    "report the mode failure and restore through a fresh terminal route",
  );
}

export function assertAcceptingAcquire(owner: ModeLeaseOwnership): void {
  if (owner.closed || owner.closing)
    throw closedModeError(owner.closed ? "closed mode manager" : "closing mode manager");
}

export function assertNotClosed(owner: ModeLeaseOwnership): void {
  if (owner.closed) throw closedModeError("closed mode manager");
}

export function assertOpen(owner: ModeLeaseOwnership): void {
  if (owner.closed || owner.closing)
    throw closedModeError(owner.closed ? "closed mode manager" : "closing mode manager");
}

export function assertSynchronous(owner: ModeLeaseOwnership): void {
  if (owner.activeOperations > 0) throw pendingModeOperationError();
}
