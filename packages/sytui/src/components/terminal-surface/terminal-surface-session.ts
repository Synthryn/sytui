import { logEvent } from "../../core/logging.ts";
import {
  ChildProcessUnavailableError,
  type ChildProcessHandle,
  type ChildProcessProvider,
  type ChildScreen,
} from "../../jsx/index.ts";
import { startInterval, type Timer } from "../../runtime/timers.ts";
import type { TerminalSurfaceState } from "./terminal-surface-types.ts";

/** How often the child's output is read; one poll is a non-blocking channel drain. */
const POLL_MS = 16;

export interface ChildSnapshot {
  readonly state: TerminalSurfaceState;
  readonly screen: ChildScreen | undefined;
  readonly error: string | undefined;
}

export interface ChildSessionOptions {
  readonly provider: ChildProcessProvider | undefined;
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly onExit: (exit: { readonly code: number | null; readonly signal: number | null }) => void;
  /** The child could not start, or its terminal failed. */
  readonly onError: (message: string) => void;
  readonly onTitle: (title: string) => void;
  readonly onBell: () => void;
  readonly onClipboardWrite: (text: string) => void;
}

/** One child process as an external store; `dispose` ends it and what it started. */
export class ChildSession {
  readonly #options: ChildSessionOptions;
  readonly #listeners = new Set<() => void>();
  #snapshot: ChildSnapshot = { state: "loading", screen: undefined, error: undefined };
  #child: ChildProcessHandle | undefined;
  #timer: Timer | undefined;
  /** Rows the view is scrolled back by; 0 follows the live screen. */
  #scrolled = 0;

  constructor(options: ChildSessionOptions) {
    this.#options = options;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): ChildSnapshot => this.#snapshot;

  #publish(next: ChildSnapshot): void {
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }

  start(columns: number, rows: number): void {
    const { provider, executable, args, cwd } = this.#options;
    if (provider === undefined) {
      const error = new ChildProcessUnavailableError().message;
      this.#publish({ state: "unsupported", screen: undefined, error });
      this.#options.onError(error);
      return;
    }
    let screen: ChildScreen;
    try {
      this.#child = provider.spawn({
        executable,
        args,
        ...(cwd === undefined ? {} : { cwd }),
        columns,
        rows,
      });
      screen = this.#child.screen();
    } catch (cause: unknown) {
      this.#fail(cause);
      return;
    }
    this.#publish({ state: "running", screen, error: undefined });
    this.#timer = startInterval(() => {
      this.#poll();
    }, POLL_MS);
  }

  /** The rows in view; output that arrives while scrolled back does not move them. */
  #view(child: ChildProcessHandle): ChildScreen {
    const before = this.#snapshot.screen?.scrolledOff ?? 0;
    let screen = child.screen(this.#scrolled);
    const grown = screen.scrolledOff - before;
    if (this.#scrolled > 0 && grown !== 0) {
      screen = child.screen(Math.max(0, this.#scrolled + grown));
    }
    this.#scrolled = screen.scrolledRows;
    return screen;
  }

  /** Scrolls the history by `rows`: negative is back, positive is towards the live screen. */
  scrollBy(rows: number): void {
    const child = this.#child;
    const shown = this.#snapshot.screen;
    if (child === undefined || shown === undefined) return;
    const target = Math.min(Math.max(this.#scrolled - rows, 0), shown.historyRows);
    if (target === this.#scrolled) return;
    this.#scrolled = target;
    let screen: ChildScreen;
    try {
      screen = this.#view(child);
    } catch (cause: unknown) {
      this.#fail(cause);
      return;
    }
    this.#publish({ ...this.#snapshot, screen });
  }

  #poll(): void {
    const child = this.#child;
    if (child === undefined) return;
    let status: ReturnType<ChildProcessHandle["poll"]>;
    let screen: ChildScreen | undefined;
    try {
      status = child.poll();
      if (status.state !== "running" || status.changed) screen = this.#view(child);
    } catch (cause: unknown) {
      this.#fail(cause);
      return;
    }
    if (status.state === "running") {
      if (screen !== undefined) this.#publish({ state: "running", screen, error: undefined });
      this.#notify(status);
      return;
    }
    this.#timer?.cancel();
    const error = status.state === "failed" ? (status.error ?? "child terminal failed") : undefined;
    this.#publish({ state: error === undefined ? "exited" : "failed", screen, error });
    this.#notify(status);
    if (error === undefined) {
      this.#options.onExit({ code: status.exitCode, signal: status.signal });
    } else this.#options.onError(error);
  }

  #notify(status: ReturnType<ChildProcessHandle["poll"]>): void {
    if (status.title !== null) this.#options.onTitle(status.title);
    if (status.clipboard !== null) this.#options.onClipboardWrite(status.clipboard);
    if (status.clipboardRefused === true) {
      logEvent("warn", "sytui.terminal-surface.clipboard-refused", {
        message: "the child asked to copy more than 1 MiB of base64; nothing was copied",
      });
    }
    if (status.bells > 0) this.#options.onBell();
  }

  /**
   * The native side threw: a limit, or a panic it contained. Its model may be half updated, so it
   * is never read again: only this pane fails, with the last good screen and the reason.
   */
  #fail(cause: unknown): void {
    this.#timer?.cancel();
    this.#close();
    const error = cause instanceof Error ? cause.message : String(cause);
    this.#publish({ state: "failed", screen: this.#snapshot.screen, error });
    this.#options.onError(error);
  }

  #close(): void {
    const child = this.#child;
    this.#child = undefined;
    try {
      child?.close();
    } catch {
      // Closing is best effort: there is nothing left to tell the child.
    }
  }

  resize(columns: number, rows: number): void {
    const child = this.#child;
    if (child === undefined || this.#snapshot.state !== "running") return;
    let screen: ChildScreen;
    try {
      child.resize(columns, rows);
      screen = this.#view(child);
    } catch (cause: unknown) {
      // The snapshot learns of an exit only on the next poll, so a fresh poll decides.
      this.#poll();
      if (this.#snapshot.state === "running") this.#fail(cause);
      return;
    }
    this.#publish({ state: "running", screen, error: undefined });
  }

  /**
   * Writes bytes to a running child; false when there is none, it has already ended, or it refused
   * the bytes (a paste over the input limit). A refused write leaves the child running.
   */
  write(bytes: Uint8Array): boolean {
    const child = this.#child;
    if (child === undefined || this.#snapshot.state !== "running") return false;
    try {
      child.write(bytes);
      return true;
    } catch {
      this.#poll();
      return false;
    }
  }

  dispose(): void {
    this.#timer?.cancel();
    this.#close();
  }
}
