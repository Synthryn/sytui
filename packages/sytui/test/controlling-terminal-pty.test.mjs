import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { stopped } from "./pty/process-liveness.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./controlling-terminal-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const noTerminal = process.platform === "win32" ? "no /dev/tty" : skip;

/** The pipeline under a job-control shell, which continues it at a key and then says how it ended. */
const PIPELINE = `exec 3>&2 2>/dev/null
printf 'two rows' | "$0" "$1" 2>&3 3>&- > "$PICKED"; s=$?
while [ -n "$(jobs -s)" ]; do echo STOPPED; read -r _; wait %%; fg >/dev/null; s=$?; done
case "$(stty -a)" in *-icanon*) echo RAW;; *) echo LINES;; esac
echo "ENDED $s"`;

function start(t, environment = {}) {
  const directory = createOwnedDirectory("sytui-controlling-terminal-");
  const picked = join(directory, "picked");
  const shell = ["--norc", "--noprofile", "-i", "-c", PIPELINE, process.execPath, CHILD];
  const terminal = nodePty.spawn("bash", shell, {
    cols: 80,
    rows: 10,
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, ...environment, PICKED: picked, TERM: "xterm-256color" },
    name: "xterm-256color",
  });
  let output = "";
  let open = true;
  terminal.onData((chunk) => (output += chunk));
  terminal.onExit(() => (open = false));
  t.after(() => {
    if (open) terminal.kill("SIGKILL");
    removeOwnedDirectory(directory);
  });
  return {
    picked: () => readFileSync(picked, "utf8"),
    type: (keys) => terminal.write(keys),
    /** What was written since the last call, once it has `text`. */
    shows: async (text) => {
      await until(
        t.signal,
        () => output.includes(text),
        () => JSON.stringify(output),
      );
      const seen = output;
      output = "";
      return seen;
    },
  };
}

const pidIn = (screen) => Number(/pid (\d+)/.exec(screen)[1]);
const leftAt = (screen) => screen.lastIndexOf("\u001b[?1049l");

void test(
  "a pipeline's picker on /dev/tty gives the terminal back at SIGTERM",
  { skip: noTerminal },
  async (t) => {
    const run = start(t);
    const pid = pidIn(await run.shows("picks two rows"));
    process.kill(pid, "SIGTERM");
    const end = await run.shows("ENDED 143");
    assert.ok(leftAt(end) >= 0, JSON.stringify(end));
    assert.ok(end.includes("LINES"), JSON.stringify(end));
  },
);

void test(
  "a pipeline's picker on /dev/tty stops at Ctrl+Z and goes on with fg",
  { skip: noTerminal },
  async (t) => {
    const run = start(t);
    const pid = pidIn(await run.shows("picks two rows"));
    run.type("\u001a");
    const stop = await run.shows("STOPPED");
    assert.ok(stopped(pid));
    assert.ok(leftAt(stop) >= 0, JSON.stringify(stop));
    run.type("\r");
    await run.shows("picks two rows");
    run.type("q");
    assert.match(await run.shows("ENDED 0"), /LINES/u);
    assert.equal(run.picked(), "picked two rows");
  },
);

void test(
  "a pipeline's picker on /dev/tty that fails ends with 1",
  { skip: noTerminal },
  async (t) => {
    const run = start(t, { SYTUI_TEST_FAILS: "1" });
    const end = await run.shows("ENDED 1");
    assert.match(end, /boom in a render/u);
    assert.match(end, /LINES/u);
  },
);
