import type { NodeTerminalOutputOwnership, StdioJobControlSignalSource } from "@sytui/host-node";
import { SytuiAppError } from "./errors.ts";
import type { SytuiInterruptOptions, SytuiJobControlHooks } from "./facade-types.ts";

type JobControlSignal = "SIGCONT" | "SIGTSTP";

export interface JobControlOptions {
  readonly enabled: boolean;
  readonly terminalOwnership: NodeTerminalOutputOwnership;
  readonly source?: StdioJobControlSignalSource;
  readonly stop?: () => void;
}

export function createJobControlSignalSource(
  jobControlHooks: SytuiJobControlHooks | undefined,
  useDefaultProcess: boolean,
): StdioJobControlSignalSource | undefined {
  if (jobControlHooks !== undefined) {
    return Object.freeze({
      on: (event: JobControlSignal, listener: () => void): unknown =>
        jobControlHooks.on(event, listener),
      removeListener: (event: JobControlSignal, listener: () => void): unknown =>
        jobControlHooks.removeListener(event, listener),
    });
  }
  if (!useDefaultProcess) return undefined;
  return Object.freeze({
    on: (event: JobControlSignal, listener: () => void): unknown => process.on(event, listener),
    removeListener: (event: JobControlSignal, listener: () => void): unknown =>
      process.removeListener(event, listener),
  });
}

export function defaultJobControlStop(): void {
  if (process.platform === "win32") return;
  process.kill(process.pid, "SIGSTOP");
}

export function resolveJobControlOptions(
  interrupts: SytuiInterruptOptions | undefined,
  runOwnedJobControl: boolean,
  processBoundaryExplicit: boolean | undefined,
  terminalOwnership: NodeTerminalOutputOwnership,
): JobControlOptions {
  if (terminalOwnership === "native" && interrupts?.jobControl === true) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message: "native terminal ownership does not provide suspend/resume restoration",
      remedy: "omit interrupts.jobControl or use host terminal ownership",
    });
  }
  const hasExplicitProcessBoundary = processBoundaryExplicit ?? interrupts?.process !== undefined;
  const enabled =
    interrupts?.enabled !== false &&
    (interrupts?.jobControl === true ||
      (interrupts?.jobControl === undefined &&
        runOwnedJobControl &&
        interrupts?.signalPolicy !== "caller" &&
        terminalOwnership !== "native"));
  if (!enabled) return Object.freeze({ enabled: false, terminalOwnership });
  const source = createJobControlSignalSource(
    interrupts?.jobControlSource,
    runOwnedJobControl && !hasExplicitProcessBoundary,
  );
  if (source === undefined) return Object.freeze({ enabled: false, terminalOwnership });
  const stop =
    interrupts?.jobControlStop ??
    (runOwnedJobControl && !hasExplicitProcessBoundary && interrupts?.jobControlSource === undefined
      ? defaultJobControlStop
      : undefined);
  return Object.freeze({
    enabled: true,
    terminalOwnership,
    ...(source === undefined ? {} : { source }),
    ...(stop === undefined ? {} : { stop }),
  });
}
