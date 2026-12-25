import { holdStderr, releaseStderr } from "./held-output.ts";
import { startInterval, type Timer } from "../runtime/timers.ts";
import type {
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
} from "./host-node-contracts.ts";
import type { PlatformOpenPlan, PlatformTeardownPlan } from "./platform-adapter.ts";
import type { StdioInputLifecycle } from "./stdio-input-lifecycle.ts";
import type { StalledInterruptWatch } from "./stalled-interrupt-watch.ts";
import type { StdioInputFraming } from "./stdio-framing.ts";
import type { StdioOutputIo } from "./stdio-io.ts";
import {
  asJobControlSignalSource,
  describeCause,
  describeCleanupFailures,
  describeModeReport,
  recordCleanupFailure,
  supportedSignals,
  type CleanupFailure,
} from "./stdio-utils.ts";
import type {
  StdioInputStream,
  StdioJobControlSignalSource,
  StdioOutputStream,
  StdioResizeSource,
  StdioSignalSource,
} from "./stdio.ts";
import type { StdioProcessSignal } from "./stdio-signals.ts";
import type { StdioTerminalMode } from "./stdio-mode.ts";
import type { ScreenMode } from "./screen.ts";

export type StdioHandleState = "closed" | "closing" | "new" | "open";

export interface StdioLifecycleOptions {
  readonly input: StdioInputStream;
  readonly inputFlow: StdioInputLifecycle;
  readonly inputIsTTY: boolean;
  readonly framing: StdioInputFraming;
  readonly interruptWatch: StalledInterruptWatch | null;
  readonly jobControl: boolean;
  readonly jobControlResume: (() => void) | null;
  readonly jobControlSource: StdioJobControlSignalSource | null;
  readonly jobControlStop: (() => void) | null;
  readonly modes: readonly StdioTerminalMode[];
  readonly onResize: (...arguments_: unknown[]) => void;
  readonly output: StdioOutputStream;
  readonly outputIo: StdioOutputIo;
  readonly outputIsTTY: boolean;
  readonly rawMode: boolean;
  readonly resizeSource: StdioResizeSource | null;
  readonly screenMode: ScreenMode;
  readonly signalSource: StdioSignalSource | null;
  readonly surfaceId: string;
}

const IDLE_CHECK_MS = 50;

// The native wake handle keeps Node alive, so "beforeExit" never comes: look at what the process
// holds. Pipe and terminal handles are the standard streams, which never finish by themselves.
function endWhenIdle(end: () => void): Timer {
  let quiet = 0;
  return startInterval(
    () => {
      const busy = process
        .getActiveResourcesInfo()
        .some((resource) => resource !== "PipeWrap" && resource !== "TTYWrap");
      quiet = busy ? 0 : quiet + 1;
      if (quiet === 2) end();
    },
    IDLE_CHECK_MS,
    { unref: true },
  );
}

/** Owns stream listeners, terminal mode transitions, and close restoration. */
export class StdioLifecycle {
  readonly #input: StdioInputStream;
  readonly #inputFlow: StdioInputLifecycle;
  readonly #inputIsTTY: boolean;
  readonly #framing: StdioInputFraming;
  readonly #interruptWatch: StalledInterruptWatch | null;
  readonly #jobControlSource: StdioJobControlSignalSource | null;
  readonly #jobControl: boolean;
  readonly #jobControlStop: (() => void) | null;
  readonly #jobControlResume: (() => void) | null;
  readonly #modes: readonly StdioTerminalMode[];
  readonly #onResizeCallback: (...arguments_: unknown[]) => void;
  readonly #output: StdioOutputStream;
  readonly #outputIo: StdioOutputIo;
  readonly #outputIsTTY: boolean;
  readonly #rawMode: boolean;
  readonly #resizeSource: StdioResizeSource | null;
  readonly #screenMode: ScreenMode;
  readonly #signalSource: StdioSignalSource | null;
  readonly #surfaceId: string;
  readonly #attachedSignals = new Set<StdioProcessSignal>();
  #activeModes: readonly StdioTerminalMode[] = [];
  #closeResult: NodeTerminalHandleCloseResult | null = null;
  #closing: Promise<NodeTerminalHandleCloseResult> | null = null;
  #idleEnd: Timer | undefined;
  #jobControlAttached = false;
  #jobControlPhase: "active" | "suspended" | "suspending" | "resuming" = "active";
  #openRawMode = false;
  #openInteractive = false;
  #state: StdioHandleState = "new";
  #outputResizeAttached = false;
  #resizeSourceAttached = false;

  readonly #onData = (chunk: unknown): void => {
    this.#framing.acceptChunk(chunk, this.#state);
    if (this.#state === "open") this.#interruptWatch?.accept(chunk);
  };

  readonly #onEnd = (): void => {
    // Only a terminal hangs up. A redirected input (docker run, cron, CI) that ends leaves the
    // app working, and the run ends once nothing is left that could change the screen.
    if (this.#inputIsTTY) this.#framing.enqueue({ outcome: "eof" }, this.#state);
    else
      this.#idleEnd ??= endWhenIdle(() => this.#framing.enqueue({ outcome: "eof" }, this.#state));
  };

  readonly #onError = (): void => {
    if (this.#state === "open") {
      this.#failAndClose("stdio input failed");
      return;
    }
    if (this.#state === "new") this.#framing.recordFailure("stdio input failed");
  };

  readonly #onClose = (): void => {
    if (this.#state === "open" && !this.#framing.eof) this.#onEnd();
  };

  readonly #onOutputError = (): void => {
    if (this.#state === "open") {
      this.#failAndClose("stdio output failed");
      return;
    }
    if (this.#state === "new") this.#framing.recordFailure("stdio output failed");
  };

  readonly #onOutputClose = (): void => {
    if (this.#state === "open") {
      this.#failAndClose("stdio output closed");
      return;
    }
    if (this.#state === "new") this.#framing.recordFailure("stdio output closed");
  };

  readonly #onSignal = (): void => {
    if (this.#state === "open") this.#failAndClose("stdio interrupted");
  };

  readonly #onSuspendSignal = (): void => {
    if (this.#state !== "open" || this.#jobControlPhase !== "active") return;
    this.#jobControlPhase = "suspending";
    try {
      const report = this.#outputIo.modes.suspendSync();
      if (report.errors.length > 0)
        return this.#failAndClose(describeModeReport("stdio suspend failed", report));
      this.#input.pause();
      // Mark suspended before calling the owner, which may deliver another signal while it stops
      // the process; that signal must not replay restoration.
      this.#jobControlPhase = "suspended";
      this.#jobControlStop?.();
    } catch (cause: unknown) {
      this.#failAndClose(`stdio suspend failed: ${describeCause(cause)}`);
    }
  };

  readonly #onContinueSignal = (): void => {
    if (this.#state !== "open" || this.#jobControlPhase !== "suspended") return;
    this.#jobControlPhase = "resuming";
    try {
      const report = this.#outputIo.modes.resumeSync();
      if (report.errors.length > 0)
        return this.#failAndClose(describeModeReport("stdio resume failed", report));
      this.#jobControlResume?.();
      this.#holdStderr();
      this.#input.resume();
      this.#jobControlPhase = "active";
    } catch (cause: unknown) {
      this.#failAndClose(`stdio resume failed: ${describeCause(cause)}`);
    }
  };

  /** While the app owns the process terminal, stray stderr must not draw over it. */
  #holdStderr(): void {
    if (this.#output === process.stdout && this.#outputIsTTY && this.#openInteractive) {
      holdStderr(this.#screenMode === "alternate-screen");
    }
  }

  readonly #onResize = (...arguments_: unknown[]): void => {
    this.#onResizeCallback(...arguments_);
  };

  constructor(options: StdioLifecycleOptions) {
    this.#input = options.input;
    this.#inputFlow = options.inputFlow;
    this.#inputIsTTY = options.inputIsTTY;
    this.#framing = options.framing;
    this.#jobControlSource = options.jobControlSource;
    this.#jobControl = options.jobControl;
    this.#jobControlStop = options.jobControlStop;
    this.#interruptWatch = options.interruptWatch;
    this.#jobControlResume = options.jobControlResume;
    this.#modes = options.modes;
    this.#onResizeCallback = options.onResize;
    this.#output = options.output;
    this.#outputIo = options.outputIo;
    this.#outputIsTTY = options.outputIsTTY;
    this.#rawMode = options.rawMode;
    this.#resizeSource = options.resizeSource;
    this.#screenMode = options.screenMode;
    this.#signalSource = options.signalSource;
    this.#surfaceId = options.surfaceId;
  }

  get state(): StdioHandleState {
    return this.#state;
  }

  open(plan: PlatformOpenPlan): NodeTerminalHandleOpenResult {
    if (this.#state !== "new") {
      return Object.freeze({ outcome: "refused", reason: "stdio terminal handle is not new" });
    }
    if (
      this.#screenMode === "split-footer" &&
      (!this.#inputIsTTY || !this.#outputIsTTY || plan.kind === "open-plain")
    ) {
      return Object.freeze({
        outcome: "refused",
        reason: "split-footer requires an interactive TTY",
      });
    }
    this.#activeModes =
      plan.kind === "open-plain"
        ? []
        : this.#screenMode === "alternate-screen"
          ? this.#modes
          : this.#modes.filter((mode) => mode !== "alternateScreen");
    this.#openRawMode = plan.kind !== "open-plain" && this.#rawMode;
    this.#openInteractive = plan.kind !== "open-plain";
    if (plan.kind === "open-plain") this.#outputIo.holdFrames();
    this.#outputIo.beginModeOpen(this.#activeModes);
    try {
      if (this.#signalSource !== null) {
        for (const signal of supportedSignals(this.#signalSource)) {
          this.#signalSource.on(signal, this.#onSignal);
          this.#attachedSignals.add(signal);
        }
      }
      const jobControlSource = this.#resolveJobControlSource();
      if (this.#jobControl && jobControlSource !== null) {
        jobControlSource.on("SIGTSTP", this.#onSuspendSignal);
        this.#jobControlAttached = true;
        jobControlSource.on("SIGCONT", this.#onContinueSignal);
      }
      this.#outputIo.activateOutput();
      this.#output.on("error", this.#onOutputError);
      this.#output.on("close", this.#onOutputClose);
      this.#outputIo.startModeBatch();
      this.#outputIo.acquireModes(this.#activeModes, this.#surfaceId);
      if (this.#framing.queueFailure !== null) throw new Error(this.#framing.queueFailure);
      if (this.#openRawMode) this.#outputIo.acquireRaw(this.#surfaceId);
      this.#input.on("data", this.#onData);
      this.#input.on("end", this.#onEnd);
      this.#input.on("error", this.#onError);
      this.#input.on("close", this.#onClose);
      if (this.#outputIsTTY) {
        this.#output.on("resize", this.#onResize);
        this.#outputResizeAttached = true;
      }
      if (this.#resizeSource !== null) {
        this.#resizeSource.on("SIGWINCH", this.#onResize);
        this.#resizeSourceAttached = true;
      }
      this.#inputFlow.start();
      if (this.#framing.queueFailure !== null) throw new Error(this.#framing.queueFailure);
      this.#holdStderr();
      this.#state = "open";
      return Object.freeze({ outcome: "opened" });
    } catch (cause: unknown) {
      const failures: CleanupFailure[] = [];
      this.#detachSignal(failures);
      this.#detachStreams(failures);
      recordCleanupFailure(failures, "pause", () => this.#inputFlow.release());
      this.#restoreAfterOutput(failures);
      failures.push({ cause, stage: "open" });
      releaseStderr();
      this.#state = "closed";
      return Object.freeze({
        outcome: "refused",
        reason: describeCleanupFailures(failures),
      });
    }
  }

  close(
    _plan: PlatformTeardownPlan,
  ): NodeTerminalHandleCloseResult | Promise<NodeTerminalHandleCloseResult> {
    if (this.#closeResult !== null) return this.#closeResult;
    if (this.#closing !== null) return this.#closing;
    if (this.#state === "new") {
      this.#state = "closed";
      this.#closeResult = Object.freeze({ outcome: "closed" });
      return this.#closeResult;
    }
    return this.#closeInternal();
  }

  #closeInternal(): NodeTerminalHandleCloseResult | Promise<NodeTerminalHandleCloseResult> {
    this.#state = "closing";
    this.#idleEnd?.cancel();
    const failures: CleanupFailure[] = [];
    this.#detachSignal(failures);
    this.#detachStreams(failures, this.#screenMode === "split-footer");
    recordCleanupFailure(failures, "output", () => this.#outputIo.flush());
    recordCleanupFailure(failures, "pause", () => this.#inputFlow.release());
    this.#restoreAfterOutput(failures);
    const printed = this.#outputIo.printHeldFrame();
    if (printed !== null) {
      this.#closing = printed
        .catch((cause: unknown) => void failures.push({ cause, stage: "output" }))
        .then(() => this.#settleClose(failures));
      return this.#closing;
    }
    // Split-footer restoration rides behind in-flight writes, including its own
    // exit bytes; the close is confirmed once those writes settle.
    if (this.#screenMode === "split-footer" && this.#outputIo.pending) {
      this.#closing = this.#outputIo.whenRestored().then(() => this.#settleClose(failures));
      return this.#closing;
    }
    return this.#settleClose(failures);
  }

  #settleClose(failures: CleanupFailure[]): NodeTerminalHandleCloseResult {
    if (this.#outputIo.restoreError !== null) {
      failures.push({ cause: this.#outputIo.restoreError, stage: "output" });
    }
    if (this.#outputIo.pending) {
      failures.push({
        cause: new Error("stdio captured output is waiting for write settlement"),
        stage: "output",
      });
    }
    const result: NodeTerminalHandleCloseResult =
      failures.length === 0
        ? Object.freeze({ outcome: "closed" })
        : Object.freeze({ outcome: "uncertain", reason: describeCleanupFailures(failures) });
    releaseStderr();
    this.#state = "closed";
    if (result.outcome === "closed") this.#closeResult = result;
    this.#framing.close();
    this.#interruptWatch?.close();
    return result;
  }

  #restoreAfterOutput(failures: CleanupFailure[]): void {
    if (this.#screenMode !== "split-footer") {
      recordCleanupFailure(failures, "mode", () => this.#outputIo.restoreModes(this.#activeModes));
      recordCleanupFailure(failures, "raw", () => this.#outputIo.restoreInput());
      recordCleanupFailure(failures, "output", () => this.#outputIo.releaseOutput());
      return;
    }
    this.#outputIo.restoreWhenSettled(
      () => {
        this.#detachResize(failures);
        return this.#outputIo.restoreModes(this.#activeModes);
      },
      () => this.#outputIo.restoreInput(),
    );
  }

  #failAndClose(reason: string): void {
    if (this.#state !== "open") return;
    this.#framing.fail(reason);
    void this.#closeInternal();
  }

  #detachStreams(failures: CleanupFailure[], keepResize = false): void {
    for (const [stream, event, listener] of [
      [this.#input, "data", this.#onData],
      [this.#input, "end", this.#onEnd],
      [this.#input, "error", this.#onError],
      [this.#input, "close", this.#onClose],
      [this.#output, "error", this.#onOutputError],
      [this.#output, "close", this.#onOutputClose],
    ] as const) {
      try {
        stream.removeListener(event, listener);
      } catch (cause: unknown) {
        failures.push({ cause, stage: "detach" });
      }
    }
    if (!keepResize) this.#detachResize(failures);
  }

  #detachResize(failures: CleanupFailure[]): void {
    if (this.#outputResizeAttached) {
      recordCleanupFailure(failures, "detach", () => {
        this.#output.removeListener("resize", this.#onResize);
        this.#outputResizeAttached = false;
      });
    }
    const resizeSource = this.#resizeSource;
    if (this.#resizeSourceAttached && resizeSource !== null) {
      recordCleanupFailure(failures, "detach", () => {
        resizeSource.removeListener("SIGWINCH", this.#onResize);
        this.#resizeSourceAttached = false;
      });
    }
  }

  #detachSignal(failures: CleanupFailure[]): void {
    const signalSource = this.#signalSource;
    const jobControlSource = this.#resolveJobControlSource();
    if (this.#attachedSignals.size === 0 && !this.#jobControlAttached) return;
    if (signalSource !== null) {
      for (const signal of this.#attachedSignals) {
        try {
          signalSource.removeListener(signal, this.#onSignal);
          this.#attachedSignals.delete(signal);
        } catch (cause: unknown) {
          failures.push({ cause, stage: "detach" });
        }
      }
    }
    if (this.#jobControlAttached && jobControlSource !== null) {
      try {
        jobControlSource.removeListener("SIGTSTP", this.#onSuspendSignal);
        jobControlSource.removeListener("SIGCONT", this.#onContinueSignal);
        this.#jobControlAttached = false;
      } catch (cause: unknown) {
        failures.push({ cause, stage: "detach" });
      }
    }
  }

  #resolveJobControlSource(): StdioJobControlSignalSource | null {
    if (this.#jobControlSource !== null) return this.#jobControlSource;
    if (this.#signalSource === null) return null;
    return asJobControlSignalSource(this.#signalSource);
  }
}
