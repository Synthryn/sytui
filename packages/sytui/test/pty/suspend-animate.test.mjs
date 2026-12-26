import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as pause } from "node:timers/promises";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { until } from "../support/until.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { procStatState } from "./process-liveness.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();
const linux = process.platform === "linux";
const CYCLES = 8;

function ps(field, pid) {
  return execFileSync("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf8" }).trim();
}

function stopped(pid) {
  try {
    // Containers often ship without ps.
    const state = linux
      ? procStatState(readFileSync(`/proc/${pid}/stat`, "utf8"))
      : ps("stat", pid);
    return state.startsWith("T");
  } catch (cause) {
    if (linux ? cause.code === "ENOENT" : cause.status === 1) return false;
    throw cause;
  }
}

/** The line settings of the app's terminal, as `stty -a` words. */
function lineSettings(pid) {
  const path = linux ? readlinkSync(`/proc/${pid}/fd/0`) : `/dev/${ps("tty", pid)}`;
  return execFileSync("stty", [linux ? "-F" : "-f", path, "-a"], { encoding: "utf8" }).split(
    /\s+/u,
  );
}

const MODE_CHANGE = new RegExp(`${String.fromCodePoint(0x1b)}\\[([?<>=]?)([\\d;]*)([hlu])`, "gu");

/** Terminal modes that are on after `output`, plus "cursor-hidden" and "keyboard" when so. */
function modesLeftOn(output) {
  const on = new Set();
  for (const [, prefix, numbers, final] of output.matchAll(MODE_CHANGE)) {
    if (prefix === "?" && final !== "u") {
      for (const mode of numbers.split(";")) {
        if (mode === "25") on[final === "l" ? "add" : "delete"]("cursor-hidden");
        else on[final === "h" ? "add" : "delete"](mode);
      }
    } else if (final === "u" && prefix === "=") {
      on[numbers.startsWith("0") ? "delete" : "add"]("keyboard");
    } else if (final === "u" && prefix === ">") on.add("keyboard");
    else if (final === "u" && prefix === "<") on.delete("keyboard");
  }
  // Synchronized output brackets one frame.
  return [...on];
}

const skip =
  nodePty === null
    ? "node-pty unavailable"
    : process.platform === "win32"
      ? "no job control"
      : false;

void test(
  "suspending an animating app gives the shell a clean terminal every time",
  { skip },
  async (t) => {
    const size = { columns: 100, rows: 30 };
    // The shell stands for a wrapper such as a package script: it shares the app's process group.
    const command = '"$0" "$1"; exit $?';
    const app = join(PTY_ROOT, "suspend-animate-app.mjs");
    const terminal = nodePty.spawn("/bin/sh", ["-c", command, process.execPath, app], {
      cols: size.columns,
      rows: size.rows,
      cwd: PTY_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    const model = createTerminalModel(size.columns, size.rows);
    let output = "";
    terminal.onData((chunk) => {
      output += chunk;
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
    const shows = async (pattern, what) => {
      await until(
        t.signal,
        () => exit !== null || pattern.test(screen()),
        () => `${what}:\n${screen()}`,
      );
      assert.equal(exit, null, `the app exited: ${what}\n${screen()}`);
    };
    const tick = () => Number(/tick (\d+)/u.exec(screen())?.[1] ?? -1);
    try {
      await shows(/tick [1-9]\d/u, "the animation never started");
      const pid = Number(/pid (\d+)/u.exec(screen())[1]);
      const wrapper = Number(/wrapper (\d+)/u.exec(screen())[1]);
      // Without this, "no modes left on" below would not cover focus reports.
      assert.ok(modesLeftOn(output).includes("1004"), "focus reports were never on");
      let typed = 0;
      for (let cycle = 0; cycle < CYCLES; cycle += 1) {
        const from = output.length;
        if (cycle % 2 === 0) {
          // Keys on both sides of the suspend key, in one read.
          terminal.write("ab\u001acd");
        } else {
          terminal.write("abcd");
          // A signal from outside, like `kill -TSTP`.
          await shows(new RegExp(`typed ${typed + 4}\\b`, "u"), "keys were lost");
          process.kill(pid, "SIGTSTP");
        }
        typed += 4;
        await until(
          t.signal,
          () => exit !== null || stopped(pid),
          () => `cycle ${cycle}: the app never stopped:\n${screen()}`,
        );
        assert.equal(
          exit,
          null,
          `cycle ${cycle}: the app exited instead of stopping:\n${screen()}`,
        );
        await until(
          t.signal,
          () => stopped(wrapper),
          () => `cycle ${cycle}: the wrapper kept running, so the shell has no prompt`,
        );
        // lint-tests-allow no-real-sleep: a stopped process writes nothing; this lets the PTY drain
        await pause(100);
        const settled = output.length;
        const settings = lineSettings(pid);
        assert.ok(
          settings.includes("icanon") && settings.includes("echo"),
          `cycle ${cycle}: the line is still raw: ${settings.join(" ")}`,
        );
        assert.deepEqual(modesLeftOn(output), [], `cycle ${cycle}: terminal modes left on`);
        // lint-tests-allow no-real-sleep: proves silence while stopped; nothing can be awaited
        await pause(50);
        assert.equal(output.length, settled, `cycle ${cycle}: bytes reached the shell`);
        const leftAt = output.lastIndexOf("\u001b[?1049l");
        assert.ok(leftAt >= from, `cycle ${cycle}: the alternate screen was not left`);
        assert.equal(
          output
            .slice(leftAt)
            .split("\u001b")
            .map((part) => part.replace(/^(?:\[[?<>=]?[\d;:]*[ -/]?[@-~]|.)/u, ""))
            .join("")
            .trim(),
          "",
          `cycle ${cycle}: text reached the shell's screen`,
        );
        process.kill(-wrapper, "SIGCONT");
        const before = tick();
        await until(
          t.signal,
          () => exit !== null || (modesLeftOn(output).includes("1049") && tick() > before + 5),
          () => `cycle ${cycle}: the animation never resumed:\n${screen()}`,
        );
        await shows(new RegExp(`typed ${typed}\\b`, "u"), `cycle ${cycle}: keys were lost`);
      }
      terminal.write("q");
      assert.equal((await exited).exitCode, 0);
    } finally {
      if (exit === null) terminal.kill();
    }
  },
);
