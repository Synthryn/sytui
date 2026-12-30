import { type Environment, processEnvironment } from "../env/env.ts";
import { runTmux } from "./clipboard-tmux.ts";
import { detectEnvironment } from "./environment.ts";
import type { SytuiTerminalReplies } from "../react/index.ts";

/**
 * tmux draws its cells again for a client that attaches but not the images that passed through it,
 * and sends no signal when the size is the same. While the app runs, have tmux send that signal.
 * The entry is numbered by process, so hooks the user set stay. Returns the removal. A terminal
 * whose `replies` name another program is not in tmux, whatever variables it inherited.
 */
export function signalOnTmuxAttach(
  replies: SytuiTerminalReplies | null,
  environment: Environment = processEnvironment(),
): () => void {
  if (detectEnvironment({ environment, replies }).graphics.route.value !== "tmux-kitty") {
    return () => undefined;
  }
  const pid = String(process.pid);
  const hook = `client-attached[${pid}]`;
  const installed = runTmux(environment, [
    "set-hook",
    "-g",
    hook,
    // An app that was killed cannot remove its hook, so the hook does when the process is gone.
    `run-shell -b 'kill -WINCH ${pid} 2>/dev/null || tmux set-hook -gu "${hook}"'`,
  ]);
  return () => {
    void installed.then((done) => done && runTmux(environment, ["set-hook", "-gu", hook]));
  };
}
