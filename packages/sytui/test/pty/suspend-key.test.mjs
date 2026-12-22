import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { procStatState } from "./process-liveness.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (check()) return true;
    await wait(25);
  }
  return false;
}

function stopped(pid) {
  try {
    // Containers often ship without ps.
    const state =
      process.platform === "linux"
        ? procStatState(readFileSync(`/proc/${pid}/stat`, "utf8"))
        : execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    return state.startsWith("T");
  } catch (cause) {
    if (process.platform === "linux" ? cause.code === "ENOENT" : cause.status === 1) return false;
    throw cause;
  }
}

for (const mode of ["full-screen", "split-footer"]) {
  void test(
    `${mode}: a key that suspends from its handler resumes after SIGCONT`,
    {
      timeout: 30_000,
      skip:
        nodePty === null
          ? "node-pty unavailable"
          : process.platform === "win32"
            ? "no job control"
            : false,
    },
    async () => {
      const size = { columns: 100, rows: 30 };
      const args = [join(PTY_ROOT, "suspend-key-app.mjs")];
      if (mode === "split-footer") args.push("--split-footer");
      const terminal = nodePty.spawn(process.execPath, args, {
        cols: size.columns,
        rows: size.rows,
        cwd: PTY_ROOT,
        env: { ...process.env, TERM: "xterm-256color" },
        name: "xterm-256color",
      });
      const model = createTerminalModel(size.columns, size.rows);
      terminal.onData((chunk) => model.replay(chunk));
      let exit = null;
      const exited = new Promise((resolve) => {
        terminal.onExit((result) => {
          exit = result;
          resolve(result);
        });
      });
      const screen = () => model.snapshot().join("\n");
      try {
        assert.ok(await until(() => screen().includes("presses 0")), screen());
        const pid = Number(/pid (\d+)/.exec(screen())[1]);
        terminal.write("z");
        await until(() => exit !== null || stopped(pid));
        assert.equal(exit, null, `the app exited instead of stopping:\n${screen()}`);
        assert.ok(stopped(pid), "the app never stopped");
        process.kill(pid, "SIGCONT");
        // The frame queued by the suspending key lands after the terminal is taken back.
        assert.ok(
          await until(() => exit !== null || screen().includes("presses 1")),
          `the resumed app never repainted:\n${screen()}`,
        );
        assert.equal(exit, null, `the app exited on resume:\n${screen()}`);
        terminal.write("q");
        assert.equal((await exited).exitCode, 0);
      } finally {
        if (exit === null) terminal.kill();
      }
    },
  );
}
