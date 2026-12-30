import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, openSync, unlinkSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Environment } from "../env/env.ts";
import { startTimer } from "../runtime/timers.ts";

const TMUX_TIMEOUT_MS = 2_000;

/** Fill tmux's paste buffer with the text, and have tmux send it to the outer terminal; false when it could not. */
export type TmuxBufferWriter = (text: string) => Promise<boolean>;

/** The server socket of a `TMUX` value, `<socket>,<server pid>,<session>`; the socket path may hold commas. */
export function tmuxSocket(value: string | undefined): string | null {
  const last = value?.lastIndexOf(",") ?? -1;
  const socketEnd = value?.lastIndexOf(",", last - 1) ?? -1;
  return value !== undefined && socketEnd > 0 ? value.slice(0, socketEnd) : null;
}

/**
 * An open file holding `input`, for a process to read as its stdin. A pipe raises SIGPIPE here when
 * the process does not start or stops reading, and the app ends on that signal. The file has lost
 * its name before the text is written, so nothing else can open it.
 */
function inputFile(input: string): number {
  const path = join(tmpdir(), `sytui-${randomUUID()}`);
  const file = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    unlinkSync(path);
    const bytes = Buffer.from(input);
    // Written by position, which leaves the offset the process reads from at the start.
    for (let at = 0; at < bytes.length;) {
      at += writeSync(file, bytes, at, bytes.length - at, at);
    }
    return file;
  } catch (cause: unknown) {
    closeSync(file);
    throw cause;
  }
}

/**
 * Run one command on the tmux server `TMUX` names; false when it could not. No shell, output is
 * discarded and the process is killed after a bounded wait.
 */
export function runTmux(
  env: Environment,
  args: readonly string[],
  input: string | null = null,
  binary = "tmux",
): Promise<boolean> {
  const socket = tmuxSocket(env.TMUX);
  if (socket === null) return Promise.resolve(false);
  let stdin: number | null = null;
  try {
    if (input !== null) stdin = inputFile(input);
  } catch {
    // No room or no right to write there: the caller has another way to send the text.
    return Promise.resolve(false);
  }
  const done = Promise.withResolvers<boolean>();
  const child = spawn(binary, ["-S", socket, ...args], {
    env: Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)),
    stdio: [stdin ?? "ignore", "ignore", "ignore"],
  });
  if (stdin !== null) closeSync(stdin);
  const timer = startTimer(() => child.kill("SIGKILL"), TMUX_TIMEOUT_MS, { unref: true });
  child.once("error", () => done.resolve(false));
  child.once("close", (code) => done.resolve(code === 0));
  return done.promise.finally(() => timer.cancel());
}

/**
 * `tmux -S <socket> load-buffer -w -`: tmux (3.2 or newer) forwards the text to the outer terminal as OSC 52
 * itself, which works with the default `set-clipboard external` and without `allow-passthrough`.
 */
export function tmuxBufferWriter(
  environment: () => Environment,
  binary = "tmux",
): TmuxBufferWriter {
  return (text) => runTmux(environment(), ["load-buffer", "-w", "-"], text, binary);
}
