import { spawn } from "node:child_process";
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
 * Run one command on the tmux server `TMUX` names; false when it could not. No shell, output is
 * discarded and the process is killed after a bounded wait.
 */
export function runTmux(
  env: Environment,
  args: readonly string[],
  input = "",
  binary = "tmux",
): Promise<boolean> {
  const socket = tmuxSocket(env.TMUX);
  if (socket === null) return Promise.resolve(false);
  const done = Promise.withResolvers<boolean>();
  const child = spawn(binary, ["-S", socket, ...args], {
    env: Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)),
    stdio: ["pipe", "ignore", "ignore"],
  });
  const timer = startTimer(() => child.kill("SIGKILL"), TMUX_TIMEOUT_MS, { unref: true });
  child.once("error", () => done.resolve(false));
  child.once("close", (code) => done.resolve(code === 0));
  // A tmux that exits before reading everything closes the pipe; the exit code already says why.
  child.stdin.once("error", () => undefined);
  child.stdin.end(input);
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
