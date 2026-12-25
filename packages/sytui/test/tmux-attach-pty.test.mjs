import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";

const CHILD = fileURLToPath(new URL("./kitty-graphics-direct-child.mjs", import.meta.url));
const TMUX_COMMAND_MS = 30_000;
const MOUSE_ON = "\u001b[?1003h";
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

function tmuxMissing() {
  try {
    execFileSync("tmux", ["-V"], { stdio: "ignore" });
    return false;
  } catch {
    return "tmux is not installed";
  }
}

/** The process and its parent as Linux reports them: a wait that hangs has to say which one is stuck. */
function processStates(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const parent = /^PPid:\s+(\d+)$/mu.exec(status)?.[1];
    return [status, parent === undefined ? "" : readFileSync(`/proc/${parent}/status`, "utf8")]
      .flatMap((text) => text.match(/^(?:Name|State|Pid):.*$/gmu) ?? [])
      .join(" ");
  } catch {
    return "no /proc entry";
  }
}

/** Whether the process was reaped; a zombie still takes signals. */
function isGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (cause) {
    if (cause?.code === "ESRCH") return true;
    throw cause;
  }
}

test(
  "attaching to tmux again repaints, and the app removes only its own hook",
  { skip: skip || tmuxMissing() },
  async (t) => {
    const directory = createOwnedDirectory("sytui-tmux-attach-");
    const socket = join(directory, "s");
    const { TMUX: _tmux, TMUX_PANE: _pane, NO_COLOR: _noColor, ...environment } = process.env;
    const env = { ...environment, TERM: "xterm-256color", SYTUI_RENDERER: "kitty" };
    const tmux = (...args) =>
      execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
        env,
        encoding: "utf8",
        // The call blocks this process, so nothing else could name a command that never returns.
        timeout: TMUX_COMMAND_MS,
      });
    t.after(() => {
      try {
        tmux("kill-server");
      } catch {
        // The server ends by itself when its last session does.
      }
      removeOwnedDirectory(directory);
    });

    tmux("new-session", "-d", "-x", "80", "-y", "24", "-s", "keep", "sleep 600");
    tmux("set-hook", "-g", "client-attached", "display-message kept");
    const hooks = () => tmux("show-hooks", "-g", "client-attached").trim().split("\n");
    const before = hooks();
    tmux("new-session", "-d", "-x", "80", "-y", "24", "-s", "app", "cat");
    const log = join(directory, "pane.log");
    tmux("pipe-pane", "-t", "app", "-O", `cat >> '${log}'`);
    tmux("respawn-pane", "-k", "-t", "app", process.execPath, CHILD);
    const output = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
    const shown = () => tmux("capture-pane", "-p", "-t", "app");
    await until(
      t.signal,
      () => shown().includes("direct-media-qualification"),
      () => output().slice(-600),
    );
    await until(
      t.signal,
      () => hooks().length === before.length + 1,
      () => hooks().join("\n"),
    );

    const seen = output().length;
    const client = nodePty.spawn("tmux", ["-S", socket, "attach", "-t", "app"], {
      cols: 80,
      rows: 24,
      env,
      name: "xterm-256color",
    });
    t.after(() => client.kill());
    await until(
      t.signal,
      () => {
        const added = output().slice(seen);
        const modes = added.indexOf(MOUSE_ON);
        return modes !== -1 && added.indexOf("direct-media-qualification", modes) !== -1;
      },
      () => output().slice(seen),
    );

    tmux("send-keys", "-t", "app", "C-c");
    await until(
      t.signal,
      () => hooks().length === before.length,
      () => hooks().join("\n"),
    );
    assert.deepEqual(hooks(), before);

    tmux("new-session", "-d", "-x", "80", "-y", "24", "-s", "killed", process.execPath, CHILD);
    await until(
      t.signal,
      () => hooks().length === before.length + 1,
      () => hooks().join("\n"),
    );
    const killed = Number(tmux("display-message", "-p", "-t", "killed", "#{pane_pid}"));
    process.kill(killed, "SIGKILL");
    const attach = () => {
      const later = nodePty.spawn("tmux", ["-S", socket, "attach", "-t", "keep"], {
        cols: 80,
        rows: 24,
        env,
        name: "xterm-256color",
      });
      t.after(() => later.kill());
    };
    // An idle tmux server on Linux can leave the killed process unreaped until a client attaches,
    // and until then it still takes the signal: the hook goes with the first attach after that.
    attach();
    await until(
      t.signal,
      () => isGone(killed),
      () => `process ${killed} survived SIGKILL: ${processStates(killed)}`,
    );
    attach();
    await until(
      t.signal,
      () => hooks().length === before.length,
      () => `${hooks().join("\n")}\n${processStates(killed)}`,
    );
    assert.deepEqual(hooks(), before);
  },
);
