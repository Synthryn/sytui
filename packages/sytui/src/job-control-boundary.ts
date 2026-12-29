import type { NodeTerminalOutputOwnership, StdioJobControlSignalSource } from "./host/index.ts";
import { SytuiAppError } from "./errors.ts";
import type { SytuiInterruptOptions, SytuiJobControlHooks } from "./facade-types.ts";
import { hasJobControlShell } from "./job-control-shell.ts";

type JobControlSignal = "SIGCONT" | "SIGTSTP";

export interface JobControlOptions {
  readonly enabled: boolean;
  readonly terminalOwnership: NodeTerminalOutputOwnership;
  readonly source?: StdioJobControlSignalSource;
  readonly stop?: () => void;
  /** Runs the SIGTSTP listeners attached to `source`, as the signal would. */
  readonly suspend?: () => void;
  /** Whether a stop would ever be continued; absent when the embedder stops the process itself. */
  readonly continuable?: () => boolean;
}

function createJobControlSignalSource(
  jobControlHooks: SytuiJobControlHooks | undefined,
  useDefaultProcess: boolean,
):
  | {
      readonly source: StdioJobControlSignalSource;
      readonly suspend: () => void;
      readonly resume: () => void;
    }
  | undefined {
  const hooks: SytuiJobControlHooks | undefined =
    jobControlHooks ??
    (useDefaultProcess
      ? {
          on: (event, listener): unknown => process.on(event, listener),
          removeListener: (event, listener): unknown => process.removeListener(event, listener),
        }
      : undefined);
  if (hooks === undefined) return undefined;
  const listeners: Record<JobControlSignal, Set<() => void>> = {
    SIGCONT: new Set(),
    SIGTSTP: new Set(),
  };
  return Object.freeze({
    source: Object.freeze({
      on: (event: JobControlSignal, listener: () => void): unknown => {
        listeners[event].add(listener);
        return hooks.on(event, listener);
      },
      removeListener: (event: JobControlSignal, listener: () => void): unknown => {
        listeners[event].delete(listener);
        return hooks.removeListener(event, listener);
      },
    }),
    suspend: (): void => {
      for (const listener of listeners.SIGTSTP) listener();
    },
    resume: (): void => {
      for (const listener of listeners.SIGCONT) listener();
    },
  });
}

function defaultJobControlStop(): void {
  if (process.platform === "win32") return;
  // The whole process group, as the terminal does: a wrapper that shares it has to stop too, or the
  // shell never gets its prompt back.
  process.kill(0, "SIGSTOP");
}

/** Ctrl+Z suspends where `SytuiApp.suspend` could, and is otherwise an ordinary key. */
export function suspendOnKey(options: JobControlOptions, platform: string): void {
  // Without a stop the terminal would be released and nothing would ever continue the app.
  if (platform === "win32" || options.stop === undefined || options.continuable?.() === false)
    return;
  options.suspend?.();
}

/** Backs `SytuiApp.suspend`: stops the process the way SIGTSTP would. */
export function requestSuspend(options: JobControlOptions, platform: string): void {
  if (platform === "win32" || options.suspend === undefined) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message:
        platform === "win32"
          ? "suspend is not available on Windows"
          : "suspend needs a job-control boundary",
      remedy: "set interrupts.jobControl: true on a POSIX terminal",
    });
  }
  if (options.stop === undefined) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message: "suspend needs a way to stop the process",
      remedy: "set interrupts.jobControlStop beside an injected job-control source",
    });
  }
  if (options.continuable?.() === false) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message: "suspend refused: no shell is there to continue the app",
      remedy: "start the app from a shell with job control",
    });
  }
  options.suspend();
}

export function resolveJobControlOptions(
  interrupts: SytuiInterruptOptions | undefined,
  runOwnedJobControl: boolean,
  processBoundaryExplicit: boolean | undefined,
  terminalOwnership: NodeTerminalOutputOwnership,
): JobControlOptions {
  const hasExplicitProcessBoundary = processBoundaryExplicit ?? interrupts?.process !== undefined;
  const enabled =
    interrupts?.jobControl === true ||
    (interrupts?.jobControl === undefined &&
      interrupts?.enabled !== false &&
      runOwnedJobControl &&
      interrupts?.signalPolicy !== "caller");
  if (!enabled) return Object.freeze({ enabled: false, terminalOwnership });
  const signals = createJobControlSignalSource(
    interrupts?.jobControlSource,
    runOwnedJobControl && !hasExplicitProcessBoundary,
  );
  if (signals === undefined) return Object.freeze({ enabled: false, terminalOwnership });
  const ownStop =
    interrupts?.jobControlStop === undefined &&
    runOwnedJobControl &&
    !hasExplicitProcessBoundary &&
    interrupts?.jobControlSource === undefined;
  const stop =
    interrupts?.jobControlStop ??
    (ownStop
      ? (): void => {
          // A SIGTSTP sent from outside must not freeze a terminal with no shell either.
          if (hasJobControlShell()) defaultJobControlStop();
          // SIGSTOP returns once the process is continued, but Node delivers SIGCONT after queued
          // work, such as a frame that would hit the released terminal. Resume first.
          signals.resume();
        }
      : undefined);
  return Object.freeze({
    enabled: true,
    terminalOwnership,
    source: signals.source,
    suspend: signals.suspend,
    ...(stop === undefined ? {} : { stop }),
    ...(ownStop ? { continuable: hasJobControlShell } : {}),
  });
}
