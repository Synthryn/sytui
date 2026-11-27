import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

void test(
  "a streaming feed that follows its tail keeps following it while the terminal narrows",
  { timeout: 40_000, skip: nodePty === null ? "node-pty unavailable" : false },
  async () => {
    const size = { columns: 120, rows: 30 };
    const terminal = nodePty.spawn(process.execPath, [join(PTY_ROOT, "stream-feed-app.mjs")], {
      cols: size.columns,
      rows: size.rows,
      cwd: PTY_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    const model = createTerminalModel(size.columns, size.rows);
    terminal.onData((chunk) => model.replay(chunk));
    const exited = new Promise((resolve) => terminal.onExit(resolve));
    const rows = () => model.snapshot();
    // The streaming reply ends in a marker: the tail is in view when the marker is just above
    // the composer (the bubble's padding may take a row or two).
    const tailIsShown = () => {
      const screen = rows();
      const composer = screen.findIndex((row) => row.startsWith("composer"));
      return (
        composer > 0 &&
        screen
          .slice(Math.max(0, composer - 3), composer)
          .join("")
          .includes("ENDMARK")
      );
    };
    try {
      await wait(2_000);
      for (const columns of [100, 80, 60, 40]) {
        terminal.resize(columns, size.rows);
        model.resize(columns, size.rows);
        await wait(700);
        const screen = rows().join("\n");
        assert.ok(tailIsShown(), `the feed left its tail at ${columns} columns:\n${screen}`);
      }
      terminal.write("q");
      assert.equal((await exited).exitCode, 0);
    } finally {
      terminal.kill();
    }
  },
);
