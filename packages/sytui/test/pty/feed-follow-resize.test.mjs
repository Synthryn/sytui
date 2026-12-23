import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { until } from "../support/until.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();

void test(
  "a streaming feed that follows its tail keeps following it while the terminal narrows",
  { timeout: 60_000, skip: nodePty === null ? "node-pty unavailable" : false },
  async (t) => {
    const size = { columns: 120, rows: 30 };
    const terminal = nodePty.spawn(process.execPath, [join(PTY_ROOT, "stream-feed-app.mjs")], {
      cols: size.columns,
      rows: size.rows,
      cwd: PTY_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    let model = createTerminalModel(size.columns, size.rows);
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
      const shown = (where) =>
        until(
          t.signal,
          tailIsShown,
          () => `the feed left its tail ${where}:\n${rows().join("\n")}`,
        );
      await shown("before any resize");
      for (const columns of [100, 80, 60, 40]) {
        // A blank model: the composer reappears only with the full repaint at the new width.
        model = createTerminalModel(columns, size.rows);
        terminal.resize(columns, size.rows);
        await shown(`at ${columns} columns`);
      }
      terminal.write("q");
      assert.equal((await exited).exitCode, 0);
    } finally {
      terminal.kill();
    }
  },
);
