import { startEngineTimer } from "./runtime/timers.ts";
import type { NodeTerminalOutputOwnership, StdioJobControlSignalSource } from "./host/index.ts";
import { SytuiAppError } from "./errors.ts";
import type { SytuiInterruptOptions, SytuiJobControlHooks } from "./facade-types.ts";
import { hasJobControlShell } from "./job-control-shell.ts";

type JobControlSignal = "SIGCONT" | "SIGTSTP";

/** What the app has asked for, so that Ctrl+Z does not suspend a second time for one press. */
interface SuspendRequests {
  /** How often `SytuiApp.suspend` was called. */
  made: number;
  /** `made` as the latest Ctrl+Z arrived, before any handler saw the key. */
  beforeKey: number;
  /** Set for the rest of the tick in which Ctrl+Z suspended the app. */
  answered: boolean;
}

export interface JobControlOptions {
  readonly enabled: boolean;
  readonly terminalOwnership: NodeTerminalOutputOwnership;
  readonly source?: StdioJobControlSignalSource;
  readonly stop?: () => void;
  /** Runs the SIGTSTP listeners attached to `source`, as the signal would. */
  readonly suspend?: () => void;
  /** Whether a stop would ever be continued; absent when the embedder stops the process itself. */
  readonly continuable?: () => boolean;
  readonly requests?: SuspendRequests;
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

/** Runs `listener` whenever the process is continued, until the app closes. */
export function onContinue(
  { source }: JobControlOptions,
  closed: AbortSignal,
  listener: () => void,
): void {
  if (source === undefined || closed.aborted) return;
  source.on("SIGCONT", listener);
  closed.addEventListener("abort", () => source.removeListener("SIGCONT", listener), {
    once: true,
  });
}

/** Call as Ctrl+Z arrives, ahead of the handlers that may answer it with `SytuiApp.suspend`. */
export function noteSuspendKey({ requests }: JobControlOptions): void {
  if (requests !== undefined) requests.beforeKey = requests.made;
}

/**
 * Ctrl+Z suspends where `SytuiApp.suspend` could, and is otherwise an ordinary key. One press
 * suspends once: not when the app already asked for it, and a request that follows is dropped.
 */
export function suspendOnKey(options: JobControlOptions, platform: string): void {
  const { requests, stop, suspend } = options;
  // Without a stop the terminal would be released and nothing would ever continue the app.
  if (requests === undefined || stop === undefined || suspend === undefined) return;
  if (platform === "win32" || options.continuable?.() === false) return;
  if (requests.made !== requests.beforeKey) return;
  requests.answered = true;
  startEngineTimer(
    () => {
      requests.answered = false;
    },
    0,
    { unref: true },
  );
  suspend();
}

/** Backs `SytuiApp.suspend`: stops the process the way SIGTSTP would. */
export function requestSuspend(options: JobControlOptions, platform: string): void {
  const { requests } = options;
  if (requests?.answered === true) return;
  if (requests !== undefined) requests.made += 1;
  if (platform === "win32" || options.suspend === undefined) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message:
        platform === "win32"
          ? "suspend is not available on Windows"
          : "suspend needs a job-control boundary",
      remedy:
        "set interrupts.jobControl: true on a POSIX terminal; with streams of your own also advanced.remote: false if they lead to the terminal of the process, or else interrupts.jobControlSource and jobControlStop",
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
    requests: { made: 0, beforeKey: 0, answered: false },
    ...(stop === undefined ? {} : { stop }),
    ...(ownStop ? { continuable: hasJobControlShell } : {}),
  });
}
