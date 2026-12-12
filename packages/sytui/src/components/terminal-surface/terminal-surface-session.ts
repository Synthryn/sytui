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
}

/**
 * One child process behind a surface, as an external store: `start` spawns it and polls its output
 * until it ends, `dispose` ends its process group. The snapshot changes only when the screen or
 * the lifecycle does.
 */
export class ChildSession {
  readonly #options: ChildSessionOptions;
  readonly #listeners = new Set<() => void>();
  #snapshot: ChildSnapshot = { state: "loading", screen: undefined, error: undefined };
  #child: ChildProcessHandle | undefined;
  #timer: Timer | undefined;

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
      this.#publish({
        state: "unsupported",
        screen: undefined,
        error: new ChildProcessUnavailableError().message,
      });
      return;
    }
    try {
      this.#child = provider.spawn({
        executable,
        args,
        ...(cwd === undefined ? {} : { cwd }),
        columns,
        rows,
      });
    } catch (cause: unknown) {
      this.#publish({ state: "failed", screen: undefined, error: String(cause) });
      return;
    }
    this.#publish({ state: "running", screen: this.#child.screen(), error: undefined });
    this.#timer = startInterval(() => {
      this.#poll();
    }, POLL_MS);
  }

  #poll(): void {
    const child = this.#child;
    if (child === undefined) return;
    const status = child.poll();
    if (status.state === "running") {
      if (status.changed) {
        this.#publish({ state: "running", screen: child.screen(), error: undefined });
      }
      return;
    }
    this.#timer?.cancel();
    const failed = status.state === "failed";
    this.#publish({
      state: failed ? "failed" : "exited",
      screen: child.screen(),
      error: failed ? (status.error ?? "child terminal failed") : undefined,
    });
    if (!failed) this.#options.onExit({ code: status.exitCode, signal: status.signal });
  }

  /** Resizes the child's PTY and screen; true when a live child took the new size. */
  resize(columns: number, rows: number): void {
    const child = this.#child;
    if (child === undefined || this.#snapshot.state !== "running") return;
    if (
      !this.#reach(() => {
        child.resize(columns, rows);
      })
    )
      return;
    this.#publish({ state: "running", screen: child.screen(), error: undefined });
  }

  /** Writes bytes to a running child; false when there is none or it has already ended. */
  write(bytes: Uint8Array): boolean {
    const child = this.#child;
    if (child === undefined || this.#snapshot.state !== "running") return false;
    return this.#reach(() => {
      child.write(bytes);
    });
  }

  /**
   * Runs a call against the child; false when the child turned out to have ended. The snapshot
   * learns of an exit only on the next poll, so a call can reach a child that has just ended: a
   * fresh poll decides, and any failure of a child still running is rethrown.
   */
  #reach(call: () => void): boolean {
    try {
      call();
      return true;
    } catch (error: unknown) {
      this.#poll();
      if (this.#snapshot.state === "running") throw error;
      return false;
    }
  }

  dispose(): void {
    this.#timer?.cancel();
    this.#child?.close();
    this.#child = undefined;
  }
}
