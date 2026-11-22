import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls the screen until `done` holds; returns the last screen either way. */
async function screenWhen(model, done) {
  let screen = "";
  for (let attempt = 0; attempt < 400; attempt += 1) {
    screen = model.snapshot().join("\n");
    if (done(screen)) return screen;
    await wait(25);
  }
  return screen;
}

void test(
  "a feed at its tail keeps the newest line in view when a sibling takes its rows",
  { timeout: 30_000, skip: nodePty === null ? "node-pty unavailable" : false },
  async () => {
    const size = { columns: 40, rows: 30 };
    const terminal = nodePty.spawn(process.execPath, [join(PTY_ROOT, "feed-tail-app.mjs")], {
      cols: size.columns,
      rows: size.rows,
      cwd: PTY_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    const model = createTerminalModel(size.columns, size.rows);
    terminal.onData((chunk) => model.replay(chunk));
    const exited = new Promise((resolve) => terminal.onExit(resolve));
    try {
      const docked = await screenWhen(model, (screen) => screen.includes("DOCK"));
      assert.ok(docked.includes("DOCK"), `the dock never appeared:\n${docked}`);
      // Give the feed the frames a follow-up pass would take; the newest line must be there.
      const settled = await screenWhen(model, (screen) => screen.includes("m2 end"));
      assert.ok(settled.includes("m2 end"), `the newest line left the view:\n${settled}`);
      terminal.write("q");
      assert.equal((await exited).exitCode, 0);
    } finally {
      terminal.kill();
    }
  },
);
