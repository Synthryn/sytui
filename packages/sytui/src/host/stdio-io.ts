import { ReadStream } from "node:tty";
import { shiftClickSetting } from "../env/env.ts";
import { startImmediate } from "../runtime/timers.ts";
import { CapturedOutput } from "./captured-output.ts";
import { createOutputWriter } from "./captured-writer.ts";
import { ModeLeaseManager, type ModeController, type ModeLeaseError } from "./mode-lease.ts";
import { fromTerminalMode, toTerminalMode, type StdioTerminalMode } from "./stdio-mode.ts";
import { concatBytes, describeCause, modeReportError, streamIsRaw } from "./stdio-utils.ts";
import type { StdioInputStream, StdioOutputStream } from "./stdio.ts";
import type { TerminalScreenGeometry, TerminalScreenOptions } from "./screen.ts";
import { setNativeConsoleRaw } from "./native-loader.ts";
import { createStdioWriter } from "./stdio-writer.ts";
import type { WriterSink } from "./writer.ts";

const MODE_SEQUENCES: Readonly<
  Record<StdioTerminalMode, Readonly<{ readonly disable: string; readonly enable: string }>>
> = Object.freeze({
  alternateScreen: Object.freeze({ disable: "\u001b[?1049l", enable: "\u001b[?1049h" }),
  bracketedPaste: Object.freeze({ disable: "\u001b[?2004l", enable: "\u001b[?2004h" }),
  cursor: Object.freeze({ disable: "\u001b[?25h", enable: "\u001b[?25l" }),
  mouse: Object.freeze({
    disable: "\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l",
    enable: "\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h",
  }),
});

export interface StdioOutputIoOptions {
  readonly getGeometry: () => TerminalScreenGeometry;
  readonly input: StdioInputStream;
  readonly output: StdioOutputStream;
  readonly screen: TerminalScreenOptions;
}

/** Owns terminal bytes, mode leases, and captured output restoration. */
export class StdioOutputIo {
  readonly #input: StdioInputStream;
  readonly #output: StdioOutputStream;
  #screen: TerminalScreenOptions;
  readonly #capturedOutput: CapturedOutput;
  readonly #sink: WriterSink;
  readonly #modeManager: ModeLeaseManager;
  #modeBatch: Uint8Array[] | null = null;
  #openedModes = false;
  #nativeRaw = false;
  #openedRaw = false;
  #heldFrame: Uint8Array | null = null;

  constructor(options: StdioOutputIoOptions) {
    this.#input = options.input;
    this.#output = options.output;
    this.#screen = options.screen;
    this.#capturedOutput = new CapturedOutput(
      createOutputWriter(this.#output),
      options.getGeometry,
      this.#screen,
      this.#output,
    );
    this.#sink = createStdioWriter(this.#output, (bytes) => this.writeFrame(bytes));
    this.#modeManager = new ModeLeaseManager(this.#createModeController());
  }

  /** Adopt a new footer height: later geometry reads and this operation use it. */
  resizeFooter(screen: TerminalScreenOptions, previous: number): Promise<void> {
    this.#screen = screen;
    this.#capturedOutput.setScreen(screen);
    return this.#capturedOutput.resizeFooter(previous);
  }

  writeAbove(rows: readonly string[]): Promise<void> {
    return this.#capturedOutput.writeAbove(rows);
  }

  rewriteAbove(
    replaced: readonly string[] | null,
    rows: readonly string[],
    kept: number,
  ): Promise<void> {
    return this.#capturedOutput.rewriteAbove(replaced, rows, kept);
  }

  leaveFooter(): void {
    this.#capturedOutput.leaveFooter();
  }

  displaceFooter(): void {
    this.#capturedOutput.displaceFooter();
  }

  placeFooter(options: { readonly anchorCursor: boolean; readonly clearOnExit: boolean }): void {
    this.#capturedOutput.placeFooter(options);
  }

  report(sequence: Uint8Array): void {
    this.#capturedOutput.writeControl(sequence);
  }

  clearScrollback(): Promise<void> {
    return this.#capturedOutput.clearScrollback();
  }

  get modes(): ModeLeaseManager {
    return this.#modeManager;
  }

  get sink(): WriterSink {
    return this.#sink;
  }

  beginModeOpen(activeModes: readonly StdioTerminalMode[]): void {
    this.#openedModes = activeModes.length > 0;
  }

  startModeBatch(): void {
    this.#modeBatch = [];
  }

  activateOutput(): void {
    this.#capturedOutput.patch(this.#output);
    this.#capturedOutput.activate();
  }

  acquireModes(activeModes: readonly StdioTerminalMode[], surfaceId: string): void {
    for (const mode of activeModes) {
      this.#modeManager.acquireSync(toTerminalMode(mode), {
        surfaceId,
        surfaceKind: "fullscreen",
      });
    }
    this.#flushModeBatch();
  }

  acquireRaw(surfaceId: string): void {
    if (typeof this.#input.setRawMode !== "function") return;
    this.#modeManager.acquireSync("raw", {
      surfaceId,
      surfaceKind: "fullscreen",
    });
    this.#openedRaw = true;
  }

  restoreModes(activeModes: readonly StdioTerminalMode[]): Error | undefined {
    if (!this.#openedModes) return undefined;
    try {
      const failures: ModeLeaseError[] = [];
      for (const mode of activeModes.toReversed()) {
        const report = this.#modeManager.restoreModeSync(toTerminalMode(mode));
        failures.push(...report.errors);
      }
      if (failures.length > 0) throw modeReportError({ restored: [], errors: failures });
      this.#openedModes = false;
    } catch (cause: unknown) {
      return cause instanceof Error ? cause : new Error(describeCause(cause));
    }
    return undefined;
  }

  restoreInput(): Error | undefined {
    if (!this.#openedRaw) {
      this.#closeModeManagerIfIdle();
      return undefined;
    }
    try {
      const report = this.#modeManager.restoreModeSync("raw");
      if (report.errors.length > 0) throw modeReportError(report);
      this.#openedRaw = false;
      this.#closeModeManagerIfIdle();
    } catch (cause: unknown) {
      return cause instanceof Error ? cause : new Error(describeCause(cause));
    }
    return undefined;
  }

  /** Give stdout back and print what was held; the screen must already be restored. */
  releaseOutput(): void {
    this.#capturedOutput.restore(this.#output);
  }

  /** Handle what was written to stdout while the terminal was lent. */
  returnOutput(): void {
    this.#capturedOutput.returnFromLoan();
  }

  restoreWhenSettled(
    restoreModes: () => Error | undefined,
    restoreInput: () => Error | undefined,
  ): void {
    this.#capturedOutput.restoreWhenSettled(this.#output, restoreModes, restoreInput);
  }

  /** Without a terminal only the newest frame is kept, and it is printed on close. */
  holdFrames(): void {
    this.#heldFrame = new Uint8Array();
  }

  /** Print the held frame, trimmed; rejects with the stream's own error (EPIPE, ENOSPC). */
  printHeldFrame(): Promise<void> | null {
    const held = this.#heldFrame;
    this.#heldFrame = null;
    if (held === null) return null;
    const text = new TextDecoder().decode(held).replace(/ +$/gmu, "").replace(/\n+$/u, "");
    if (text === "") return null;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    // Stays attached after a failure: an EPIPE must not become uncaught.
    this.#output.on("error", reject);
    this.#capturedOutput.writeFinal(new TextEncoder().encode(`${text}\n`), (error) => {
      if (error === undefined || error === null) {
        resolve();
        // A stream reports a failure after its callback but before the next turn of the loop.
        startImmediate(() => this.#output.removeListener("error", reject));
      } else reject(error);
    });
    return promise;
  }

  flush(): void {
    this.#capturedOutput.flush();
  }

  whenRestored(): Promise<void> {
    return this.#capturedOutput.restored;
  }

  writeFrame(bytes: Uint8Array): boolean | Promise<void> {
    if (this.#heldFrame !== null) {
      this.#heldFrame = Uint8Array.from(bytes);
      return true;
    }
    return this.#capturedOutput.writeFrame(bytes);
  }

  get pending(): boolean {
    return this.#capturedOutput.pending;
  }

  get restoreError(): unknown {
    return this.#capturedOutput.restoreError;
  }

  /**
   * The native module holds the raw mode of the process's own terminal: `setRawMode(false)` waits
   * for queued output to drain.
   */
  #setRaw(enabled: boolean): void {
    // The module acts on descriptor 0: only for the stream Node itself reads it with.
    const own =
      this.#input === process.stdin &&
      this.#input instanceof ReadStream &&
      (enabled || this.#nativeRaw);
    if (own && setNativeConsoleRaw(enabled)) this.#nativeRaw = enabled;
    else this.#input.setRawMode?.(enabled);
  }

  #createModeController(): ModeController {
    return {
      read: (mode) => {
        if (mode === "raw") {
          return this.#nativeRaw || streamIsRaw(this.#input) ? "enabled" : "disabled";
        }
        return "unknown";
      },
      set: (mode, enabled) => {
        if (mode === "raw") {
          if (typeof this.#input.setRawMode !== "function") {
            throw new Error("stdio input does not support raw mode");
          }
          this.#setRaw(enabled);
          return;
        }
        const stdioMode = fromTerminalMode(mode);
        if (stdioMode === null) throw new Error(`stdio mode is not supported: ${mode}`);
        let sequence = MODE_SEQUENCES[stdioMode][enabled ? "enable" : "disable"];
        if (stdioMode === "mouse" && shiftClickSetting()) {
          sequence = enabled ? `${sequence}\u001b[>1s` : `\u001b[>0s${sequence}`;
        }
        const bytes = new TextEncoder().encode(sequence);
        if (this.#modeBatch !== null) {
          this.#modeBatch.push(bytes);
          return;
        }
        this.#capturedOutput.writeControl(bytes);
      },
    };
  }

  #flushModeBatch(): void {
    const batch = this.#modeBatch;
    this.#modeBatch = null;
    if (batch === null) return;
    const bytes = concatBytes(batch);
    if (bytes.byteLength > 0) this.#capturedOutput.writeControl(bytes);
  }

  #closeModeManagerIfIdle(): void {
    if (
      this.#modeManager.snapshot.leases.some(
        (lease) => lease.count > 0 || lease.state === "restoring",
      )
    ) {
      return;
    }
    const report = this.#modeManager.closeSync();
    if (report.errors.length > 0) throw modeReportError(report);
  }
}
