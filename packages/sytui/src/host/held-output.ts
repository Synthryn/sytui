import { AsyncLocalStorage } from "node:async_hooks";
import { shiftClickSetting } from "../env/env.ts";
import { logEvent } from "../core/logging.ts";
import { loadNativeBinding } from "./native-loader.ts";
import { consoleOutput } from "../core/console-output.ts";
import type { HeldStderr } from "./native-session-types.ts";
import { isSizeReadFailure } from "./resize-source.ts";
import { writeAll, writeWithoutHanging } from "../runtime/write-all.ts";

/**
 * Off: synchronized output, every mouse mode, focus and colour-scheme reports, alternate scroll,
 * bracketed paste, reverse wrap, the pointer shape,
 * the kitty keyboard flags, styles and a link a cut frame left open. On: autowrap and the cursor. What the native session changed
 * beyond that, such as the background, only it can put back as it was; it tells the watcher too.
 */
export const RESTORE_MODES =
  "\u001b[?2026l\u001b[?1000l\u001b[?1002l\u001b[?1003l\u001b[?1004l\u001b[?1016l\u001b[?1006l\u001b[?1007l\u001b[?2004l\u001b[?45l\u001b[?2031l\u001b]22;\u001b\\\u001b[=0;1u\u001b[>4m\u001b[0m\u001b]8;;\u001b\\\u001b[?7h\u001b[?25h";

/**
 * For a session that could not put back what it changed: the configured cursor shape, cursor colour
 * and background, and the main screen, where tmux showed a menu on the other one.
 */
export const RESET_CHANGES = "\u001b[0 q\u001b]112\u001b\\\u001b]111\u001b\\\u001b[?1047l";

/**
 * Free the side margins and the scroll region a cut frame left, then show the normal screen.
 * Freeing the region homes the
 * cursor, so an app that owns no screen of its own does not write it.
 */
export const LEAVE_ALTERNATE_SCREEN = "\u001b[?69l\u001b[r\u001b[?1049l";

/** The newest held bytes an app prints after it gives the terminal back. */
export const MAX_HELD_BYTES = 1_048_576;

/** A queue that drops its oldest writes so that at most `MAX_HELD_BYTES` stay. */
export class HeldBytes {
  #chunks: Uint8Array[] = [];
  #length = 0;

  add(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    const kept =
      bytes.byteLength > MAX_HELD_BYTES ? bytes.subarray(-MAX_HELD_BYTES) : bytes.slice();
    this.#chunks.push(kept);
    this.#length += kept.byteLength;
    while (this.#length > MAX_HELD_BYTES) {
      const oldest = this.#chunks[0];
      if (oldest === undefined) break;
      const excess = this.#length - MAX_HELD_BYTES;
      if (oldest.byteLength > excess) this.#chunks[0] = oldest.subarray(excess);
      else this.#chunks.shift();
      this.#length -= Math.min(excess, oldest.byteLength);
    }
  }

  take(): Uint8Array | null {
    if (this.#length === 0) return null;
    const bytes = Buffer.concat(this.#chunks, this.#length);
    this.#chunks = [];
    this.#length = 0;
    return bytes;
  }
}

const releases = new Set<() => void>();

/** Run `release` when the terminal is given back before the app closes; returns its removal. */
export function onHeldOutputExit(release: () => void): () => void {
  releases.add(release);
  return () => void releases.delete(release);
}

/** Print everything held, for an app that is suspended or a process that exits without closing it. */
export function releaseHeldOutput(): void {
  for (const release of releases) release();
  releaseStderr();
}

let stderr: HeldStderr | null = null;
/** Whether descriptor 2 was moved away from the terminal, not only watched. */
let moved = false;
let alternate = false;
/** What standard error held or was sent while the terminal was lent. */
const keptStderr = new HeldBytes();
/** Held output a terminal that stopped reading did not take, not yet said. */
let lost = 0;

const loanScope = new AsyncLocalStorage<object>();
/** By output stream, the loan that has its terminal: apps on other terminals in this process go on. */
const loans = new WeakMap<object, object>();

/**
 * Name the loan that has the terminal of `output`, once its modes are restored. Until it ends
 * nothing may write mode bytes.
 */
export function markTerminalLent(output: object, loan: object): void {
  loans.set(output, loan);
}

/** Called before the modes are taken back. A later loan of the same terminal goes on. */
export function endTerminalLoan(output: object, loan: object): void {
  if (loans.get(output) === loan) loans.delete(output);
}

export function terminalLent(output: object): boolean {
  return loans.has(output);
}

/** Run a loan's work, whose own output reaches the terminal. */
export function runForLoan<Result>(token: object, work: () => Result): Result {
  return loanScope.run(token, work);
}

/** Whether the caller is the work of the loan that has the terminal of `output`. */
export function writesForLoan(output: object): boolean {
  const loan = loans.get(output);
  return loan !== undefined && loanScope.getStore() === loan;
}

/**
 * Keep descriptor 2 away from the terminal until `releaseStderr`, so that a panic or a fatal error
 * is not written into the screen and lost. Without a native artifact stderr stays where it is.
 */
export function holdStderr(alternateScreen: boolean): void {
  alternate = alternateScreen;
  if (stderr !== null) return;
  restoreStreamWrites();
  // Node builds the stream from the descriptor's kind, which has to be the terminal.
  process.stderr.off("error", ignoreSizeFailure).on("error", ignoreSizeFailure);
  try {
    const held = loadNativeBinding().heldStderr;
    const modes = shiftClickSetting() ? `\u001b[>0s${RESTORE_MODES}` : RESTORE_MODES;
    const leave = alternate ? `${modes}${LEAVE_ALTERNATE_SCREEN}` : modes;
    moved = held?.hold(leave, true) === true;
    // Kept even when nothing moved: the release also ends the watch for a crash.
    stderr = held ?? null;
    if (moved) redirectStreamWrites();
    else holdStreamWrites();
  } catch (cause: unknown) {
    logEvent("warn", "terminal.stderr_not_held", { cause: String(cause) });
  }
}

/** Have `restore` written should the process be killed, until `releaseStderr`. Holds nothing. */
export function watchTerminal(restore: string): void {
  if (stderr !== null) return;
  try {
    const held = loadNativeBinding().heldStderr;
    moved = held?.hold(restore, false) === true;
    stderr = held ?? null;
  } catch (cause: unknown) {
    logEvent("warn", "terminal.not_watched", { cause: String(cause) });
  }
}

/** Have `remove` take the progress off the terminal's tab should the process be killed. */
export function noteProgress(remove: string): void {
  try {
    loadNativeBinding().heldStderr?.noteProgress(remove);
  } catch (cause: unknown) {
    logEvent("warn", "terminal.progress_not_watched", { cause: String(cause) });
  }
}

/** What undoes the changes the session has made and not put back. */
export function sessionChanges(): string {
  return loadNativeBinding().heldStderr?.changes() ?? "";
}

/**
 * Node reads the size of `process.stderr` at every resize. The stream can stand on descriptor 2
 * itself, which is no terminal while it is held, and the failure would end the app. Any other error
 * ends it as it would without this listener.
 */
function ignoreSizeFailure(cause: unknown): void {
  if (isSizeReadFailure(cause)) return;
  if (process.stderr.listenerCount("error") === 1) throw cause;
}

/**
 * libuv writes a terminal through a descriptor of its own, so `process.stderr` has to be sent to
 * the held descriptor by hand. A stream something else already replaced stays as it is.
 */
function redirectStreamWrites(): void {
  if (Object.hasOwn(process.stderr, "write")) return;
  Object.defineProperty(process.stderr, "write", {
    configurable: true,
    writable: true,
    value: writeHeld,
  });
}

/**
 * Windows has no descriptor hold, so what goes through `process.stderr` waits in memory. Native
 * writes and a crash still reach the console there.
 */
function holdStreamWrites(): void {
  if (process.platform !== "win32" || !process.stderr.isTTY) return;
  keepStreamWrites();
}

function keepStreamWrites(): void {
  if (Object.hasOwn(process.stderr, "write")) return;
  Object.defineProperty(process.stderr, "write", {
    configurable: true,
    writable: true,
    value: writeLent,
  });
}

function restoreStreamWrites(): void {
  const write: unknown = Reflect.get(process.stderr, "write");
  if (write === writeHeld || write === writeLent) Reflect.deleteProperty(process.stderr, "write");
}

/** During a loan only its work writes to the terminal; everything else waits. */
function writeLent(
  chunk: string | Uint8Array,
  encoding?: BufferEncoding | (() => void),
  callback?: () => void,
): boolean {
  if (writesForLoan(process.stdout)) return writeHeld(chunk, encoding, callback);
  consoleOutput.current?.written("stderr", [chunk, encoding]);
  keptStderr.add(
    typeof chunk === "string"
      ? Buffer.from(chunk, typeof encoding === "string" ? encoding : undefined)
      : chunk,
  );
  const done = typeof encoding === "function" ? encoding : callback;
  if (done !== undefined) queueMicrotask(done);
  return true;
}

function writeHeld(
  chunk: string | Uint8Array,
  encoding?: BufferEncoding | (() => void),
  callback?: () => void,
): boolean {
  consoleOutput.current?.written("stderr", [chunk, encoding]);
  lost += writeAll(
    2,
    typeof chunk === "string"
      ? Buffer.from(chunk, typeof encoding === "string" ? encoding : undefined)
      : chunk,
  );
  const done = typeof encoding === "function" ? encoding : callback;
  if (done !== undefined) queueMicrotask(done);
  return true;
}

/** The terminal did not take all of the restore bytes. */
let unrestored = false;

/**
 * Write restore bytes to the terminal. What one that stopped reading does not take, the watcher
 * writes once it reads again. With no watcher this waits for the terminal, as other terminal
 * programs do: giving up would leave the shell in the app's modes.
 */
export function writeRestore(bytes: string): void {
  const buffer = Buffer.from(bytes);
  if (stderr === null) writeAll(1, buffer);
  else if (writeWithoutHanging(1, buffer) > 0) unrestored = true;
}

/** Give descriptor 2 back and keep what was written to it. */
function takeStderr(lent = false): void {
  const held = stderr;
  if (held === null) return;
  stderr = null;
  if (moved) restoreStreamWrites();
  try {
    const text = held.release(lent ? null : unrestored);
    unrestored = false;
    if (text !== null && text !== "") keptStderr.add(Buffer.from(text));
  } catch (cause: unknown) {
    logEvent("error", "terminal.stderr_release_failed", { cause: String(cause) });
  }
}

/** Give descriptor 2 to a loan: its work writes there, and what was held stays held. */
export function lendStderr(): void {
  if (stderr === null) return;
  takeStderr(true);
  // A standard error that was never moved, such as a file, goes on as it was.
  if (moved) keepStreamWrites();
}

/** Give descriptor 2 back and print what was written to it; call once the terminal is restored. */
export function releaseStderr(): void {
  takeStderr();
  restoreStreamWrites();
  process.stderr.off("error", ignoreSizeFailure);
  const bytes = keptStderr.take();
  if (bytes !== null) {
    const text = Buffer.from(bytes).toString();
    // A password field that held a part of this may be empty by now, so nothing could take it out.
    logEvent("warn", "terminal.held_stderr", { text }, { bytes: bytes.byteLength });
    printHeld(2, bytes);
  }
  reportLostOutput();
}

/** Print held output on a restored terminal, without waiting for one that takes nothing. */
export function printHeld(descriptor: 1 | 2, bytes: Uint8Array): void {
  lost += writeWithoutHanging(descriptor, bytes);
}

function reportLostOutput(): void {
  if (lost === 0) return;
  const bytes = lost;
  lost = 0;
  logEvent("warn", "terminal.held_output_lost", { bytes });
  writeWithoutHanging(
    2,
    Buffer.from(
      `sytui: ${bytes} bytes of held output were not printed: the terminal stopped reading\n`,
    ),
  );
}

// Escape sequences other than colors, and control characters.
const NOT_A_ROW = new RegExp(
  String.raw`\u001b(?!\[[0-9;:]*m)(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|.)|[\u0000-\u001a\u001c-\u001f\u007f-\u009f]`,
  "g",
);

/** A row the native writer can append: colors stay, anything that would move the cursor does not. */
export function plainRow(row: string): string {
  const line = row.endsWith("\r") ? row.slice(0, -1) : row;
  // A progress line rewrites itself with carriage returns; only its last state is a row.
  return line
    .slice(line.lastIndexOf("\r") + 1)
    .replaceAll("\t", "    ")
    .replace(NOT_A_ROW, "");
}
