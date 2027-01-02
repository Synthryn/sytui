import { logEvent } from "../core/logging.ts";
import { toAppError, TerminalAppError } from "./app-error.ts";
import {
  holdStderr,
  lendStderr,
  endTerminalLoan,
  markTerminalLent,
  releaseStderr,
  runForLoan,
} from "./held-output.ts";
import { ignore, ignoreInterrupts, INTERRUPTS, type IgnoredInterrupts } from "./loan-signals.ts";
import { startImmediate, type Timer, whenProcessIdle } from "../runtime/timers.ts";
import { noteSuspension } from "../runtime/suspension.ts";
import type {
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
} from "./host-node-contracts.ts";
import { takeNativeUnreadInput } from "./native-loader.ts";
import type { PlatformOpenPlan, PlatformTeardownPlan } from "./platform-adapter.ts";
import { isSizeReadFailure, readSizeAgain } from "./resize-source.ts";
import type { StdioInputLifecycle } from "./stdio-input-lifecycle.ts";
import type { StalledInterruptWatch } from "./stalled-interrupt-watch.ts";
import type { StdioInputFraming } from "./stdio-framing.ts";
import type { StdioOutputIo } from "./stdio-io.ts";
import {
  asJobControlSignalSource,
  concatBytes,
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
import type { InterruptDecision, TerminalLoan } from "./terminal-loan.ts";
import { holdsInterrupt, keepForNextApp, takeKeptInput, typedInput } from "./typeahead.ts";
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
  readonly processTerminal: boolean;
  readonly rawMode: boolean;
  readonly resizeSource: StdioResizeSource | null;
  readonly screenMode: ScreenMode;
  readonly signalSource: StdioSignalSource | null;
  readonly surfaceId: string;
}

/** What the owner of the handle does around lending the terminal. */
export interface StdioLoanHooks {
  /** Give the session's and the native modes back. */
  readonly suspend: () => void;
  /** Take them again. */
  readonly resume: () => void;
  /** Stop the process for the shell; nothing is restored again. */
  readonly stop: () => void;
  /** Asked for a Ctrl+C that was typed while the terminal was being given away. */
  readonly interrupt: InterruptDecision;
}

interface ActiveLoan {
  readonly hooks: StdioLoanHooks;
  /** Null when the signals are not the process's own. */
  interrupts: IgnoredInterrupts | null;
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
  readonly #processTerminal: boolean;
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
  #loan: ActiveLoan | null = null;
  #openRawMode = false;
  #openInteractive = false;
  #state: StdioHandleState = "new";
  #outputResizeAttached = false;
  #resizeSourceAttached = false;

  /** What is typed once the app closes, for the one that follows it; null before that. */
  #forNextApp: Uint8Array[] | null = null;

  readonly #onData = (chunk: unknown): void => {
    if (this.#forNextApp === null) this.#framing.acceptChunk(chunk, this.#state);
    // The session reads the terminal while this thread waits for it, so what it read came first.
    else if (typeof chunk === "string" || chunk instanceof Uint8Array) {
      this.#forNextApp.push(takeNativeUnreadInput(), Buffer.from(chunk));
    }
    if (this.#state === "open") this.#interruptWatch?.accept(chunk);
  };

  readonly #onEnd = (): void => {
    // Only a terminal hangs up. A redirected input (docker run, cron, CI) that ends leaves the
    // app working, and the run ends once nothing is left that could change the screen.
    if (this.#inputIsTTY) this.#framing.enqueue({ outcome: "eof" }, this.#state);
    else
      this.#idleEnd ??= whenProcessIdle(() =>
        this.#framing.enqueue({ outcome: "eof" }, this.#state),
      );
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

  readonly #onOutputError = (cause?: unknown): void => {
    if (isSizeReadFailure(cause)) return;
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
    noteSuspension(true);
    if (this.#loan !== null) return this.#stopWhileLent(this.#loan);
    this.#jobControlPhase = "suspending";
    try {
      const failed = this.#giveBackModes();
      if (failed !== null) return this.#failAndClose(failed);
      // Mark suspended before calling the owner, which may deliver another signal while it stops
      // the process; that signal must not replay restoration.
      this.#jobControlPhase = "suspended";
      this.#jobControlStop?.();
    } catch (cause: unknown) {
      // The stop did not happen: take every mode back and keep running. Only a terminal that
      // cannot be taken back ends the session.
      if (this.#jobControlPhase === "suspended") {
        this.#onContinueSignal();
        return;
      }
      this.#failAndClose(`stdio suspend failed: ${describeCause(cause)}`);
    }
  };

  /** A lent terminal stays suspended through SIGCONT: the phase is still active. */
  readonly #onContinueSignal = (): void => {
    noteSuspension(false);
    if (this.#state !== "open" || this.#jobControlPhase !== "suspended") return;
    this.#jobControlPhase = "resuming";
    try {
      const failed = this.#takeBack(this.#jobControlResume);
      if (failed !== null) return this.#failAndClose(failed);
      this.#jobControlPhase = "active";
    } catch (cause: unknown) {
      this.#failAndClose(`stdio resume failed: ${describeCause(cause)}`);
    }
  };

  /**
   * The app closes and handles no more input: what it has not read, and what is typed until the
   * terminal is given back, goes to the next app on the process's own terminal.
   */
  keepInput(): void {
    if (this.#forNextApp !== null || this.#state !== "open" || !this.#ownsProcessTerminal()) return;
    if (this.#loan !== null || this.#jobControlPhase !== "active") return;
    this.#forNextApp = [...this.#framing.takeQueuedInput()];
  }

  /** Whether this handle reads what is typed at the process's own terminal. */
  #ownsProcessTerminal(): boolean {
    return this.#input === process.stdin && this.#inputIsTTY && this.#openInteractive;
  }

  /** A terminal that is suspended or lent is read again when it is taken back. */
  holdInput(hold: boolean): void {
    if (hold) this.#inputFlow.hold();
    else if (this.#loan === null && this.#jobControlPhase === "active") this.#inputFlow.flow();
  }

  /** Restore the handle's modes and stop reading; returns why that failed. */
  #giveBackModes(): string | null {
    this.#outputIo.leaveFooter();
    const report = this.#outputIo.modes.suspendSync();
    if (report.errors.length > 0) return describeModeReport("stdio suspend failed", report);
    this.#input.pause();
    return null;
  }

  /** Take the modes, the owner's state and the input back; returns why that failed. */
  #takeBack(resumeOwner: (() => void) | null): string | null {
    const report = this.#outputIo.modes.resumeSync();
    if (report.errors.length > 0) return describeModeReport("stdio resume failed", report);
    this.#outputIo.displaceFooter();
    resumeOwner?.();
    this.#holdStderr();
    this.#input.resume();
    // A stopped process is not told of a resize: the signal goes to the shell in the foreground.
    readSizeAgain(this.#output);
    return null;
  }

  #stopWhileLent(loan: ActiveLoan): void {
    try {
      loan.hooks.stop();
    } catch (cause: unknown) {
      logEvent("warn", "terminal.stop_failed", { cause: String(cause) });
    }
  }

  /** Give the terminal away without stopping the process. */
  async lend(hooks: StdioLoanHooks): Promise<TerminalLoan> {
    this.#assertLendable();
    const loan: ActiveLoan = { hooks, interrupts: null };
    this.#loan = loan;
    let ownerSuspended = false;
    let typed: Uint8Array = new Uint8Array();
    try {
      const failed = this.#giveBackModes();
      if (failed !== null) throw new Error(failed);
      ownerSuspended = true;
      hooks.suspend();
      // Typed before the terminal was lent, so it is the app's.
      if (this.#ownsProcessTerminal()) typed = typedInput(takeNativeUnreadInput());
      if (this.#output === process.stdout) lendStderr();
      this.#listenForInterrupts(false);
    } catch (cause: unknown) {
      this.#loan = null;
      this.#listenForInterrupts(true);
      this.#abortLoan(ownerSuspended ? hooks.resume : null);
      throw toAppError("terminal lend", cause);
    }
    markTerminalLent(this.#output, loan);
    if (this.#processTerminal && (this.#signalSource ?? process) === process) {
      loan.interrupts = ignoreInterrupts();
    }
    // A paused stdin stops reading one turn later.
    await new Promise<void>((resolve) => void startImmediate(resolve));
    const ends = holdsInterrupt(typed) && hooks.interrupt();
    let returned: boolean | undefined;
    return Object.freeze({
      run: async <Result>(work: () => Promise<Result> | Result): Promise<Result> =>
        await runForLoan(loan, async () => await work()),
      end: (): boolean => {
        if (returned !== undefined) return returned;
        returned = false;
        returned = this.#endLoan(loan);
        if (returned && !ends && typed.byteLength > 0) this.#onData(typed);
        return returned;
      },
    });
  }

  #assertLendable(): void {
    const refused =
      this.#state !== "open"
        ? "the terminal is not open"
        : !this.#openInteractive
          ? "the terminal is not owned"
          : this.#jobControlPhase !== "active"
            ? "the terminal is suspended"
            : this.#loan !== null
              ? "the terminal is already lent"
              : null;
    if (refused === null) return;
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "an open, owned terminal that is neither suspended nor lent",
      refused,
      "lend a running app's terminal once at a time",
    );
  }

  /** Undo a partial give-back; a terminal that cannot be taken back ends the session. */
  #abortLoan(resumeOwner: (() => void) | null): void {
    try {
      const failed = this.#takeBack(resumeOwner);
      if (failed !== null) this.#failAndClose(failed);
    } catch (cause: unknown) {
      this.#failAndClose(`stdio resume failed: ${describeCause(cause)}`);
    }
  }

  #endLoan(loan: ActiveLoan): boolean {
    this.#loan = null;
    endTerminalLoan(this.#output, loan);
    // The app closed during the loan: the modes are already restored, only held output is left.
    if (this.#state !== "open") {
      loan.interrupts?.release();
      this.#outputIo.releaseOutput();
      this.#releaseStderr();
      return false;
    }
    let failed: string | null;
    try {
      failed = this.#takeBack(loan.hooks.resume);
    } catch (cause: unknown) {
      failed = `stdio resume failed: ${describeCause(cause)}`;
    }
    loan.interrupts?.release();
    this.#listenForInterrupts(true);
    if (failed !== null) {
      this.#failAndClose(failed);
      throw toAppError("terminal return", new Error(failed));
    }
    this.#outputIo.returnOutput();
    this.#onResize();
    return true;
  }

  /** While the app owns the process terminal, stray stderr must not draw over it. */
  #holdStderr(): void {
    if (this.#output === process.stdout && this.#outputIsTTY && this.#openInteractive) {
      holdStderr(this.#screenMode === "alternate-screen");
    }
  }

  /** An app on another terminal never held it. */
  #releaseStderr(): void {
    if (this.#output === process.stdout) releaseStderr();
  }

  readonly #onResize = (...arguments_: unknown[]): void => {
    // The size is read again when a lent terminal returns.
    if (this.#loan === null) this.#onResizeCallback(...arguments_);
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
    this.#processTerminal = options.processTerminal;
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
      const typed = this.#ownsProcessTerminal() ? takeKeptInput() : null;
      if (typed !== null) this.#onData(typed);
      return Object.freeze({ outcome: "opened" });
    } catch (cause: unknown) {
      const failures: CleanupFailure[] = [];
      this.#detachSignal(failures);
      this.#detachStreams(failures);
      recordCleanupFailure(failures, "pause", () => this.#inputFlow.release());
      this.#restoreAfterOutput(failures);
      failures.push({ cause, stage: "open" });
      this.#releaseStderr();
      if (this.#ownsProcessTerminal()) takeNativeUnreadInput();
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
    const lent = this.#loan !== null;
    // Before this handle and the app detach their own listeners.
    this.#loan?.interrupts?.reattach();
    this.#detachSignal(failures);
    this.#detachStreams(failures, !lent && this.#screenMode === "split-footer");
    if (!lent) recordCleanupFailure(failures, "output", () => this.#outputIo.flush());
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
    if (!lent && this.#screenMode === "split-footer" && this.#outputIo.pending) {
      this.#closing = this.#outputIo.whenRestored().then(() => this.#settleClose(failures));
      return this.#closing;
    }
    return this.#settleClose(failures);
  }

  #settleClose(failures: CleanupFailure[]): NodeTerminalHandleCloseResult {
    if (this.#outputIo.restoreError !== null) {
      failures.push({ cause: this.#outputIo.restoreError, stage: "output" });
    }
    // A lent terminal's held output waits for the loan to end, and so does what is still written.
    if (this.#loan === null && this.#outputIo.pending) {
      failures.push({
        cause: new Error("stdio captured output is waiting for write settlement"),
        stage: "output",
      });
    }
    const result: NodeTerminalHandleCloseResult =
      failures.length === 0
        ? Object.freeze({ outcome: "closed" })
        : Object.freeze({ outcome: "uncertain", reason: describeCleanupFailures(failures) });
    if (this.#loan === null) this.#releaseStderr();
    this.#state = "closed";
    if (result.outcome === "closed") this.#closeResult = result;
    this.#framing.close();
    if (this.#forNextApp !== null) {
      keepForNextApp(concatBytes([...this.#forNextApp, takeNativeUnreadInput()]));
    } else if (this.#ownsProcessTerminal()) {
      // Nobody reads it any more.
      takeNativeUnreadInput();
    }
    this.#interruptWatch?.close();
    return result;
  }

  #restoreAfterOutput(failures: CleanupFailure[]): void {
    const lent = this.#loan !== null;
    if (lent || this.#screenMode !== "split-footer") {
      // Suspended modes release without writing, and a lent stdout stays captured until `end`.
      recordCleanupFailure(failures, "mode", () => this.#outputIo.restoreModes(this.#activeModes));
      recordCleanupFailure(failures, "raw", () => this.#outputIo.restoreInput());
      if (!lent) recordCleanupFailure(failures, "output", () => this.#outputIo.releaseOutput());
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
    logEvent("warn", "terminal.failed", { reason });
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

  /**
   * Ctrl+C and Ctrl+\\ from an injected source are dropped while the terminal is lent. A listener
   * stays attached so a source backed by the process cannot fall back to ending it. The process's
   * own listeners are all set aside by `ignoreInterrupts` instead.
   */
  #listenForInterrupts(listen: boolean): void {
    const source = this.#signalSource;
    if (source === null || source === process) return;
    for (const signal of INTERRUPTS) {
      if (!this.#attachedSignals.has(signal)) continue;
      source.on(signal, listen ? this.#onSignal : ignore);
      source.removeListener(signal, listen ? ignore : this.#onSignal);
    }
  }

  #resolveJobControlSource(): StdioJobControlSignalSource | null {
    if (this.#jobControlSource !== null) return this.#jobControlSource;
    if (this.#signalSource === null) return null;
    return asJobControlSignalSource(this.#signalSource);
  }
}
