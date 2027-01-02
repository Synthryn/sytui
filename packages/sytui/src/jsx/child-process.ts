export const CHILD_PROCESS_MAX_DIMENSION = 512;

export interface ChildProcessOptions {
  /** Executable path or name; never passed through a shell. */
  readonly executable: string;
  readonly args: readonly string[];
  /** Working directory; the parent's when absent. */
  readonly cwd?: string;
  readonly columns: number;
  readonly rows: number;
  /** Whether the scheme the child is told when it asks is light; read again at every poll. */
  readonly lightScheme?: () => boolean;
}

export type ChildProcessState = "running" | "exited" | "failed" | "closed";

export interface ChildProcessStatus {
  readonly state: ChildProcessState;
  /** The screen changed since the previous poll. */
  readonly changed: boolean;
  /** Exit code of a child that exited by itself. */
  readonly exitCode: number | null;
  readonly signal: number | null;
  readonly error: string | null;
  /** The newest window title the child set since the previous poll. */
  readonly title: string | null;
  /** The newest text the child asked to put on the clipboard since the previous poll. */
  readonly clipboard: string | null;
  /** The child asked to copy a text over the limit of 1 MiB as base64, which was dropped. */
  readonly clipboardRefused?: boolean;
  /** How often the child rang the bell since the previous poll. */
  readonly bells: number;
}

/** A style with colours resolved to `default`, an ANSI name (`red`, `bright-red`) or `#rrggbb`. */
export interface ChildScreenStyle {
  readonly foreground: string;
  readonly background: string;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikethrough?: boolean;
  readonly inverse: boolean;
}

/** Adjacent cells of one row that share a style. */
export interface ChildScreenRun {
  readonly text: string;
  /** Index into `ChildScreen.styles`. */
  readonly style: number;
}

export interface ChildScreen {
  readonly columns: number;
  readonly rows: number;
  readonly cursor: Readonly<{ row: number; column: number }> | null;
  readonly alternate: boolean;
  readonly applicationCursor: boolean;
  readonly bracketedPaste: boolean;
  /** Pointer reporting: 0 off, 1000 press and release, 1002 drag, 1003 any motion. */
  readonly mouse: 0 | 1000 | 1002 | 1003;
  readonly mouseSgr: boolean;
  /** Rows of history above the live screen. */
  readonly historyRows: number;
  /**
   * Rows that went from the screen into the history so far. It goes on when the history is full and
   * drops its oldest rows, so a view scrolled back by this much more still shows the same rows.
   */
  readonly scrolledOff: number;
  /** How many rows of the history this view is scrolled back by; 0 is the live screen. */
  readonly scrolledRows: number;
  readonly styles: readonly ChildScreenStyle[];
  readonly lines: readonly (readonly ChildScreenRun[])[];
}

export interface ChildProcessHandle {
  /** Consumes pending child output without blocking. */
  poll(): ChildProcessStatus;
  /** The screen, scrolled back by at most `scrolledRows` rows of history. */
  screen(scrolledRows?: number): ChildScreen;
  write(bytes: Uint8Array): void;
  resize(columns: number, rows: number): void;
  /**
   * Ends the child and everything it started: a hangup (on Windows a close event) first, a kill
   * after a grace period. Idempotent.
   */
  close(): void;
}

export interface ChildProcessProvider {
  spawn(options: ChildProcessOptions): ChildProcessHandle;
}

export class ChildProcessUnavailableError extends Error {
  constructor() {
    super(
      "TerminalSurface needs a native child-process provider: render under a SyTUI host with a native artifact for this platform",
    );
    this.name = "ChildProcessUnavailableError";
  }
}
