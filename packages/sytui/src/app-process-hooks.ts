import { constants } from "node:os";
import { runExitSaves } from "./core/exit-saves.ts";
import { TerminalAppError } from "./host/app-error.ts";
import { forgetListener } from "./host/loan-signals.ts";
import type {
  SytuiInterruptOptions,
  SytuiOwnedProcessHooks,
  SytuiProcessHooks,
  SytuiProcessSignal,
} from "./index.ts";

const POSIX_PROCESS_SIGNALS: readonly SytuiProcessSignal[] = Object.freeze([
  "SIGINT",
  "SIGTERM",
  "SIGHUP",
  "SIGQUIT",
  "SIGABRT",
  "SIGPIPE",
]);
const WINDOWS_PROCESS_SIGNALS: readonly SytuiProcessSignal[] = Object.freeze([
  "SIGINT",
  "SIGTERM",
  "SIGHUP",
  "SIGBREAK",
]);
const PROCESS_SIGNAL_PRIORITY: Readonly<Record<SytuiProcessSignal, number>> = Object.freeze({
  SIGINT: 10,
  SIGBREAK: 10,
  SIGTERM: 20,
  SIGHUP: 20,
  SIGPIPE: 20,
  SIGQUIT: 30,
  SIGABRT: 40,
});

export function resolveProcessHooks(options: SytuiInterruptOptions | undefined): SytuiProcessHooks {
  return options?.process ?? defaultProcessHooks();
}

/** Keep the most forceful process signal observed while cleanup is pending. */
export function escalateProcessSignal(
  current: SytuiProcessSignal | null,
  next: SytuiProcessSignal,
): SytuiProcessSignal {
  if (current === null) return next;
  return PROCESS_SIGNAL_PRIORITY[next] > PROCESS_SIGNAL_PRIORITY[current] ? next : current;
}

export function requireOwnedProcessHooks(processHooks: SytuiProcessHooks): SytuiOwnedProcessHooks {
  if (isOwnedProcessHooks(processHooks)) return processHooks;
  throw new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "a complete owned process boundary",
    "an incomplete owned process boundary",
    "provide on, removeListener, raise, onFailure, removeFailureListener, and rethrow or use caller-owned signal policy",
  );
}

function defaultProcessHooks(): SytuiProcessHooks {
  return {
    on: (signal, listener) => process.on(signal, listener),
    removeListener: (signal, listener) => {
      forgetListener(signal, listener);
      return process.removeListener(signal, listener);
    },
    supportedSignals: processSupportedSignals(process.platform),
    raise: (signal): void => {
      // Windows cannot send itself SIGHUP or SIGBREAK, and what it can send ends the process
      // without the exit listeners that put the console back.
      if (process.platform === "win32") process.exit(128 + constants.signals[signal]);
      // A signal that kills the process skips the `exit` listeners.
      runExitSaves();
      process.kill(process.pid, signal);
    },
    onFailure: (event, listener): unknown => process.on(event, listener),
    removeFailureListener: (event, listener): unknown => process.removeListener(event, listener),
    rethrow: (cause): void => {
      queueMicrotask(() => {
        throw cause;
      });
    },
  };
}

function isOwnedProcessHooks(value: SytuiProcessHooks): value is SytuiOwnedProcessHooks {
  try {
    return (
      typeof value.on === "function" &&
      typeof value.removeListener === "function" &&
      typeof value.raise === "function" &&
      typeof value.onFailure === "function" &&
      typeof value.removeFailureListener === "function" &&
      typeof value.rethrow === "function"
    );
  } catch {
    return false;
  }
}

export function processSignals(processHooks: SytuiProcessHooks): readonly SytuiProcessSignal[] {
  const supported = processHooks.supportedSignals;
  if (supported === undefined) return processSupportedSignals(process.platform);
  const supportedSet = new Set<SytuiProcessSignal>(supported);
  const candidates = processSupportedSignals(process.platform);
  return Object.freeze(candidates.filter((signal) => supportedSet.has(signal)));
}

function processSupportedSignals(platform: string): readonly SytuiProcessSignal[] {
  return platform === "win32" ? WINDOWS_PROCESS_SIGNALS : POSIX_PROCESS_SIGNALS;
}
