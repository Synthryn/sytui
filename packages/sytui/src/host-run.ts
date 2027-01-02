import { tuneHeapForApp } from "./process-memory.ts";
import { processEnvironment } from "./env/env.ts";
import { terminalVariables } from "./host/process-terminal.ts";
import {
  applySytuiRunSignal,
  cleanupRunHandlers,
  combineInterruptCleanupFailure,
  installInterruptHandlers,
  installProcessFailureHandlers,
  resolveRunProcessBoundary,
  withServedInterrupts,
} from "./app-process-boundary.ts";
import { escalateProcessSignal } from "./app-process-hooks.ts";
import { createSourceAppInternal } from "./host-app.ts";
import type { SourceAppOptions } from "./host-source.ts";
import { adaptPublicFailure } from "./error-boundary.ts";
import { SytuiAppError } from "./errors.ts";
import type { SytuiApp, SytuiProcessSignal, SytuiRunReceipt } from "./facade-types.ts";
import { logEvent } from "./core/logging.ts";
import { startImmediate } from "./runtime/timers.ts";
import { guardTerminalUntilExit } from "./terminal-exit-guard.ts";
import type { NativeSessionHandle } from "./host/index.ts";

function logAppStart<State>(options: SourceAppOptions<State>): void {
  const output = options.advanced?.output ?? process.stdout;
  logEvent("info", "sytui.app.start", {
    columns: output.columns ?? null,
    rows: output.rows ?? null,
    term:
      options.advanced?.environment?.term ??
      (terminalVariables(options.advanced) ?? processEnvironment()).TERM ??
      null,
  });
}

function logAppExit(
  outcome:
    | Readonly<{ readonly kind: "fulfilled"; readonly value: SytuiRunReceipt }>
    | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>,
  processFailed: boolean,
  processSignal: SytuiProcessSignal | null,
): void {
  const failed =
    processFailed ||
    outcome.kind === "rejected" ||
    (processSignal === null && outcome.value.signal === null && outcome.value.error !== null);
  logEvent("info", "sytui.app.exit", {
    reason: failed
      ? "error"
      : (processSignal ?? (outcome.kind === "fulfilled" ? outcome.value.signal : null) ?? "normal"),
    framesWritten: outcome.kind === "fulfilled" ? outcome.value.framesWritten : null,
  });
}

/**
 * Resolves once the signals that came so far have reached their listeners. Closing blocks this thread
 * until the terminal answers, and a signal that came meanwhile is lost if its listener goes first.
 */
async function arrivedSignals(): Promise<void> {
  // Signals are read between two turns, and the first of these may still belong to the current one.
  await new Promise<void>((resolve) => void startImmediate(resolve));
  await new Promise<void>((resolve) => void startImmediate(resolve));
}

/** Run a source-backed app with process-owned signals, failures and cleanup until exit. Internal: see `run`. */
export async function runSourceApp<State>(
  given: SourceAppOptions<State>,
  onCreated?: (app: SytuiApp<State>) => void,
): Promise<SytuiRunReceipt> {
  tuneHeapForApp();
  const options = withServedInterrupts(given);
  const interrupts = options.advanced?.interrupts;
  let processBoundary: ReturnType<typeof resolveRunProcessBoundary>;
  try {
    processBoundary = resolveRunProcessBoundary(interrupts);
  } catch (cause: unknown) {
    throw adaptPublicFailure(cause);
  }
  const ownedProcessHooks = processBoundary.owned;
  let app: SytuiApp<State> | null = null;
  let sourceHandedOver = false;
  // Signal handlers go in before the app takes the terminal, or a signal in between would kill
  // the process with the terminal still taken. A listener only runs once the app is assigned.
  const closing = { close: async () => app?.close() };
  let removeSignals: (() => void) | null = null;
  let removeProcessFailures: (() => void) | null = null;
  let processSignal: SytuiProcessSignal | null = null;
  let processFailure: { readonly cause: unknown } | null = null;
  let dropExitGuard: (() => void) | null = null;
  const opened: { session: NativeSessionHandle | null } = { session: null };
  let outcome:
    | Readonly<{ readonly kind: "fulfilled"; readonly value: SytuiRunReceipt }>
    | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;
  try {
    removeSignals = installInterruptHandlers(
      closing,
      options.advanced?.interrupts,
      (signal) => {
        processSignal = escalateProcessSignal(processSignal, signal);
      },
      ownedProcessHooks ?? undefined,
    );
    removeProcessFailures = installProcessFailureHandlers(
      closing,
      options.advanced?.interrupts,
      (_event, cause): void => {
        // Asked too late: the app was ending already, and that is no reason to fail.
        if (cause instanceof SytuiAppError && cause.code === "SYTUI_APP_CLOSED") {
          logEvent("warn", "app.request_after_close", { message: cause.message });
          return;
        }
        processFailure ??= Object.freeze({ cause });
      },
      ownedProcessHooks ?? undefined,
    );
    sourceHandedOver = true;
    if ((options.advanced?.output ?? process.stdout) === process.stdout && process.stdout.isTTY) {
      const screen = options.advanced?.screenMode ?? "alternate-screen";
      dropExitGuard = guardTerminalUntilExit(screen === "alternate-screen", () => opened.session);
    }
    app = createSourceAppInternal(options, true, processBoundary.explicit, opened);
    logAppStart(options);
    onCreated?.(app);
    const running = app.run();
    outcome = Object.freeze({ kind: "fulfilled", value: await running });
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      await (sourceHandedOver ? app : options.source)?.dispose();
    } catch (disposeCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, disposeCause);
    }
    outcome = Object.freeze({ kind: "rejected", cause: failure });
  }
  // Only giving a terminal back blocks. Without one, the SIGPIPE beside a write that failed would
  // hide why the run failed.
  if (removeSignals !== null && dropExitGuard !== null) await arrivedSignals();
  dropExitGuard?.();
  outcome = cleanupRunHandlers(outcome, removeSignals, removeProcessFailures);
  const pendingProcessFailure = processFailure as {
    readonly cause: unknown;
  } | null;
  logAppExit(outcome, pendingProcessFailure !== null, processSignal);
  if (pendingProcessFailure !== null) {
    if (ownedProcessHooks === null) {
      throw new SytuiAppError({
        code: "SYTUI_APP_INVALID_STATE",
        message: "a fatal process failure without an owned process boundary",
        remedy: "provide an owned process boundary or use caller-owned signal policy",
      });
    }
    ownedProcessHooks.rethrow(pendingProcessFailure.cause);
  }
  if (processSignal !== null && processSignal !== "interrupt" && processSignal !== "terminate") {
    if (ownedProcessHooks === null) {
      throw new SytuiAppError({
        code: "SYTUI_APP_INVALID_STATE",
        message: "a terminating process signal without an owned process boundary",
        remedy: "provide an owned process boundary or use caller-owned signal policy",
      });
    }
    ownedProcessHooks.raise(processSignal);
  }
  if (outcome.kind === "rejected") throw adaptPublicFailure(outcome.cause);
  return applySytuiRunSignal(outcome.value, processSignal);
}
