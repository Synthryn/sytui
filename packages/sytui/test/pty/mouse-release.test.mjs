import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { until } from "../support/until.mjs";
import { jobControlShell } from "./job-control-shell.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { stopped } from "./process-liveness.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();

const TRACKING_ON = "\u001b[?1003h";
const TRACKING_OFF = "\u001b[?1003l";
const PASTE_ON = "\u001b[?2004h";
const PASTE_OFF = "\u001b[?2004l";

void test(
  "an app releases the mouse, keeps paste through suspend, and takes the mouse again",
  {
    skip:
      nodePty === null
        ? "node-pty unavailable"
        : process.platform === "win32"
          ? "no job control"
          : false,
  },
  async (t) => {
    const size = { columns: 100, rows: 30 };
    const terminal = nodePty.spawn(
      "bash",
      jobControlShell([process.execPath, join(PTY_ROOT, "mouse-release-app.mjs")]),
      {
        cols: size.columns,
        rows: size.rows,
        cwd: PTY_ROOT,
        env: { ...process.env, TERM: "xterm-256color" },
        name: "xterm-256color",
      },
    );
    const model = createTerminalModel(size.columns, size.rows);
    let bytes = "";
    let mark = 0;
    terminal.onData((chunk) => {
      bytes += chunk;
      model.replay(chunk);
    });
    let exit = null;
    const exited = new Promise((resolve) => {
      terminal.onExit((result) => {
        exit = result;
        resolve(result);
      });
    });
    const screen = () => model.snapshot().join("\n");
    const since = () => bytes.slice(mark);
    let pid;
    const describe = () =>
      `pid ${pid} stopped ${pid !== undefined && stopped(pid)}\n${screen()}\n${JSON.stringify(bytes.slice(-2000))}`;
    const wait = async (done) => {
      // Inside the test timeout, so a wait that never ends says what it saw.
      const signal = AbortSignal.any([t.signal, AbortSignal.timeout(20_000)]);
      await until(signal, () => done() || exit !== null, describe);
      assert.ok(done(), `the app exited first:\n${describe()}`);
    };
    try {
      await wait(() => screen().includes("pointer idle") && bytes.includes(TRACKING_ON));
      assert.ok(bytes.includes(PASTE_ON));
      pid = Number(/pid (\d+)/.exec(screen())[1]);

      terminal.write("\u001b[<35;2;1M");
      await wait(() => screen().includes("pointer over"));

      mark = bytes.length;
      terminal.write("R");
      await wait(() => since().includes(TRACKING_OFF) && screen().includes("pointer left"));
      assert.ok(!since().includes(PASTE_OFF), "paste stays bracketed while released");

      terminal.write("\u001b[200~first\nsecond\u001b[201~");
      await wait(() => screen().includes("second"));
      assert.ok(screen().includes("submits 0"), screen());

      mark = bytes.length;
      terminal.write("Z");
      // The modes are restored before the app stops itself; the shell is asked to resume it after.
      await wait(() => since().includes(PASTE_OFF) && stopped(pid));
      mark = bytes.length;
      terminal.write("\r");
      await wait(() => since().includes(PASTE_ON));
      // A paste after resume is drawn once the whole mode replay has been written.
      terminal.write("\u001b[200~third\u001b[201~");
      await wait(() => screen().includes("third"));
      assert.ok(!since().includes(TRACKING_ON), "suspend and resume keep the mouse released");

      mark = bytes.length;
      terminal.write("T");
      await wait(() => since().includes(TRACKING_ON));
      terminal.write("\u001b[<35;2;1M");
      await wait(() => screen().includes("pointer over"));

      mark = bytes.length;
      terminal.write("Q");
      await wait(() => exit !== null);
      assert.equal((await exited).exitCode, 0);
      assert.ok(since().includes(TRACKING_OFF) && since().includes(PASTE_OFF), since());
    } finally {
      if (exit === null) terminal.kill();
    }
  },
);
