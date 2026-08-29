import { kill as killProcess } from "node:process";

const PROCESS_EXIT_POLL_MS = 10;

interface CloseEventSource {
  once(event: "close", listener: () => void): unknown;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
}

export function createProcessCloseObservation(process: CloseEventSource): {
  readonly promise: Promise<void>;
  readonly attach: () => void;
} {
  let resolveClose: (() => void) | null = null;
  const promise = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });
  return {
    promise,
    attach: (): void => {
      if (process.exitCode !== null || process.signalCode !== null) {
        resolveClose?.();
        return;
      }
      process.once("close", () => resolveClose?.());
    },
  };
}

export function observeProcessClose(
  closePromise: Promise<void>,
  timeoutMs: number,
): Promise<boolean> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError("process close observation timeout must be non-negative");
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (observed: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(observed);
    };
    const timer = setTimeout(() => settle(false), timeoutMs);
    void closePromise.then(
      () => settle(true),
      () => settle(false),
    );
  });
}

export function observeProcessExit(pid: number | undefined, timeoutMs: number): Promise<boolean> {
  if (pid === undefined) return Promise.resolve(false);
  if (hasProcessExited(pid)) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (observed: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(interval);
      resolve(observed);
    };
    const timer = setTimeout(() => settle(hasProcessExited(pid)), timeoutMs);
    const interval = setInterval(() => {
      if (hasProcessExited(pid)) settle(true);
    }, PROCESS_EXIT_POLL_MS);
  });
}

export const processPidExitError = (): Error =>
  new Error("Component artifact process PID exit was not independently observed");

function hasProcessExited(pid: number): boolean {
  try {
    killProcess(pid, 0);
    return false;
  } catch (cause: unknown) {
    return isErrno(cause, "ESRCH") || isErrno(cause, "ENOENT") || isErrno(cause, "EINVAL");
  }
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}
