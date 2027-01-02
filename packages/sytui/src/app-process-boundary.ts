import { startTimer, type Timer } from "./runtime/timers.ts";
import { TerminalAppError } from "./host/app-error.ts";
import { restoreNativeConsole } from "./host/native-loader.ts";
import { onProcessTerminal } from "./host/process-terminal.ts";
import { logEvent } from "./core/logging.ts";
import type { SytuiAdvancedAppOptions } from "./facade-types.ts";
import type {
  SytuiOwnedProcessHooks,
  SytuiProcessFailureEvent,
  SytuiInterruptOptions,
  SytuiProcessHooks,
  SytuiProcessSignal,
  SytuiRunReceipt,
  SytuiRunSignal,
} from "./index.ts";
import { createInterruptCloser } from "./app-lifecycle.ts";
import { isTerminatingRunSignal } from "./run-signal-boundary.ts";
import {
  escalateProcessSignal,
  processSignals,
  requireOwnedProcessHooks,
  resolveProcessHooks,
} from "./app-process-hooks.ts";

const MAX_INTERRUPT_CLEANUP_FAILURES = 2;

const PROCESS_FAILURE_EVENTS: readonly SytuiProcessFailureEvent[] = Object.freeze([
  "uncaughtException",
  "unhandledRejection",
]);

export interface SytuiRunProcessBoundary {
  readonly explicit: boolean;
  readonly owned: SytuiOwnedProcessHooks | null;
}

type SytuiRunOutcomeState<Value> =
  | Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;

/**
 * How long cleanup may take after a terminating signal before the process ends anyway. An
 * interactive interrupt is not bounded: the app may be asking the user to confirm.
 */
export const SHUTDOWN_WATCHDOG_MS = 3_000;
const SHUTDOWN_WATCHDOG_SIGNALS: ReadonlySet<SytuiProcessSignal> = new Set([
  "SIGTERM",
  "SIGHUP",
  "SIGQUIT",
  "SIGABRT",
  "SIGPIPE",
]);

export function installInterruptHandlers(
  app: Readonly<{ close: () => Promise<unknown> }>,
  options: SytuiInterruptOptions | undefined,
  onSignal?: (signal: SytuiProcessSignal) => void,
  ownedProcessHooks?: SytuiOwnedProcessHooks,
): () => void {
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return () => undefined;
  }
  const processHooks = ownedProcessHooks ?? requireOwnedProcessHooks(resolveProcessHooks(options));
  const signals = processSignals(processHooks);
  if (signals.length === 0) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "a process boundary with at least one supported signal",
      "no supported process signals",
      "declare a supported signal or use caller-owned signal policy",
    );
  }
  const closeOnInterrupt = createInterruptCloser(() => app.close());
  const installed: Array<readonly [SytuiProcessSignal, () => void]> = [];
  let removed = false;
  let pendingSignal: SytuiProcessSignal | null = null;
  let watchdog: Timer | null = null;
  const armWatchdog = (signal: SytuiProcessSignal): void => {
    if (!SHUTDOWN_WATCHDOG_SIGNALS.has(signal)) return;
    pendingSignal = escalateProcessSignal(pendingSignal, signal);
    watchdog ??= startTimer(
      (): void => {
        // Cleanup did not finish: stop waiting and let the signal end the process.
        const strongest = pendingSignal ?? signal;
        removed = true;
        try {
          removeInterruptHandlers(processHooks, installed);
        } finally {
          // The signal ends the process without its `exit` listeners.
          try {
            restoreNativeConsole();
          } catch {
            // The process ends either way, and its terminal may be what is stuck.
          }
          processHooks.raise(strongest);
        }
      },
      SHUTDOWN_WATCHDOG_MS,
      { unref: true },
    );
  };
  const listeners: readonly (readonly [SytuiProcessSignal, () => void])[] = signals.map(
    (signal): readonly [SytuiProcessSignal, () => void] => [
      signal,
      (): void => {
        onSignal?.(signal);
        armWatchdog(signal);
        closeOnInterrupt();
      },
    ],
  );
  try {
    for (const [signal, listener] of listeners) {
      processHooks.on(signal, listener);
      installed.push([signal, listener]);
    }
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      removeInterruptHandlers(processHooks, installed);
    } catch (cleanupCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, cleanupCause);
    }
    throw failure;
  }
  return (): void => {
    watchdog?.cancel();
    watchdog = null;
    if (removed) return;
    removeInterruptHandlers(processHooks, installed);
    removed = true;
  };
}

/** Uncaught errors end the app cleanly even with `enabled: false`: that is about Ctrl+C and signals. */
function handlesFailures(options: SytuiInterruptOptions | undefined): boolean {
  return options?.signalPolicy !== "caller" && options?.failures !== false;
}

export function installProcessFailureHandlers(
  app: Readonly<{ close: () => Promise<unknown> }>,
  options: SytuiInterruptOptions | undefined,
  notifyFailure?: (event: SytuiProcessFailureEvent, cause: unknown) => void,
  ownedProcessHooks?: SytuiOwnedProcessHooks,
): () => void {
  if (!handlesFailures(options)) {
    return () => undefined;
  }
  const processHooks = ownedProcessHooks ?? requireOwnedProcessHooks(resolveProcessHooks(options));
  const closeOnFailure = createInterruptCloser(() => app.close());
  const listeners: readonly (readonly [SytuiProcessFailureEvent, (cause: unknown) => void])[] =
    PROCESS_FAILURE_EVENTS.map(
      (event): readonly [SytuiProcessFailureEvent, (cause: unknown) => void] => [
        event,
        (cause: unknown): void => {
          notifyFailure?.(event, cause);
          closeOnFailure();
        },
      ],
    );
  const installed: Array<readonly [SytuiProcessFailureEvent, (cause: unknown) => void]> = [];
  try {
    for (const [event, listener] of listeners) {
      processHooks.onFailure(event, listener);
      installed.push([event, listener]);
    }
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      removeProcessFailureHandlers(processHooks, installed);
    } catch (cleanupCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, cleanupCause);
    }
    throw failure;
  }
  let removed = false;
  return (): void => {
    if (removed) return;
    removeProcessFailureHandlers(processHooks, installed);
    removed = true;
  };
}

/**
 * An app that is not on the process's own terminal leaves the signals and failures of the process to
 * the program that serves it, unless that hands it a boundary. Its Ctrl+Z never stops the process.
 */
export function withServedInterrupts<
  Options extends { readonly advanced?: SytuiAdvancedAppOptions | undefined },
>(options: Options): Options {
  const { advanced } = options;
  if (onProcessTerminal(advanced)) return options;
  // Copied first: a getter may return a different boundary the second time.
  const given = { ...advanced?.interrupts };
  const chosen = given.process !== undefined || given.signalPolicy !== undefined;
  if (
    !chosen &&
    (advanced?.remote ?? advanced?.environment?.remote) === undefined &&
    advanced?.input?.isTTY === true &&
    advanced.output?.isTTY === true
  ) {
    logEvent("warn", "app.terminal_unknown", {
      message:
        "input and output are terminals this process does not know: no restore at SIGTERM, no exit code 1 after a failure, no Ctrl+Z",
      remedy:
        "set advanced.remote: false for the terminal the program was started on, true for any other",
    });
  }
  const interrupts: SytuiInterruptOptions = {
    ...given,
    ...(chosen ? {} : { signalPolicy: "caller" }),
    ...(given.jobControlSource === undefined ? { jobControl: false } : {}),
  };
  return { ...options, advanced: { ...advanced, interrupts } };
}

export function resolveRunProcessBoundary(
  options: SytuiInterruptOptions | undefined,
): SytuiRunProcessBoundary {
  // Read once: a getter may return a different boundary the second time.
  const configured = options?.process;
  const explicit = configured !== undefined;
  if (
    options?.signalPolicy === "caller" ||
    (options?.enabled === false && !handlesFailures(options))
  ) {
    return Object.freeze({ explicit, owned: null });
  }
  return Object.freeze({
    explicit,
    owned: requireOwnedProcessHooks(configured ?? resolveProcessHooks(undefined)),
  });
}

export function cleanupRunHandlers<Value>(
  outcome: SytuiRunOutcomeState<Value>,
  removeSignals: (() => void) | null,
  removeProcessFailures: (() => void) | null,
): SytuiRunOutcomeState<Value> {
  return applyRunHandlerCleanup(
    applyRunHandlerCleanup(outcome, removeSignals),
    removeProcessFailures,
  );
}

function applyRunHandlerCleanup<Value>(
  outcome: SytuiRunOutcomeState<Value>,
  remove: (() => void) | null,
): SytuiRunOutcomeState<Value> {
  if (remove === null) return outcome;
  try {
    remove();
    return outcome;
  } catch (cause: unknown) {
    return outcome.kind === "rejected"
      ? Object.freeze({
          kind: "rejected",
          cause: combineInterruptCleanupFailure(outcome.cause, cause),
        })
      : Object.freeze({ kind: "rejected", cause });
  }
}

export function applySytuiRunSignal(
  receipt: SytuiRunReceipt,
  signal: SytuiRunSignal | null,
): SytuiRunReceipt {
  if (signal === null) return receipt;
  const outcome = isTerminatingRunSignal(signal) ? "terminated" : "closed";
  return Object.freeze({ ...receipt, outcome, signal });
}

function removeInterruptHandlers(
  processHooks: SytuiProcessHooks,
  listeners: readonly (readonly [SytuiProcessSignal, () => void])[],
): void {
  const failures: unknown[] = [];
  for (const [signal, listener] of listeners) {
    try {
      processHooks.removeListener(signal, listener);
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
      "SyTUI interrupt handler cleanup failed",
    );
  }
}

function removeProcessFailureHandlers(
  processHooks: SytuiProcessHooks,
  listeners: readonly (readonly [SytuiProcessFailureEvent, (cause: unknown) => void])[],
): void {
  const removeFailureListener = processHooks.removeFailureListener;
  if (removeFailureListener === undefined) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "a process boundary with a failure cleanup hook",
      "missing removeFailureListener",
      "provide paired process failure hooks or use caller-owned policy",
    );
  }
  const failures: unknown[] = [];
  for (const [event, listener] of listeners) {
    try {
      removeFailureListener.call(processHooks, event, listener);
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
      "SyTUI process failure handler cleanup failed",
    );
  }
}

export function combineInterruptCleanupFailure(primary: unknown, cleanup: unknown): AggregateError {
  return new AggregateError(
    [primary, cleanup],
    "SyTUI application and interrupt handler cleanup failed",
  );
}
