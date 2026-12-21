import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./modal-caret-repaint-pty-child.mjs", import.meta.url));
const STARTUP_MS = 30_000;
const SETTLE_MS = 800;

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "a caret-only move in a modal text field does not repaint the screen",
  { timeout: STARTUP_MS + 20_000, skip },
  async () => {
    const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 80,
      rows: 12,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...inherited, COLORTERM: "truecolor", TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    let output = "";
    let lastWrite = Date.now();
    terminal.onData((chunk) => {
      output += chunk;
      lastWrite = Date.now();
      // The terminal supports synchronized output (DECRQM 2026 answers "reset", i.e. available).
      if (chunk.includes("\u001b[?2026$p")) terminal.write("\u001b[?2026;2$y");
      for (let query = 1; query < chunk.split("\u001b[6n").length; query += 1) {
        terminal.write("\u001b[3;4R");
      }
      for (let query = 1; query < chunk.split("\u001b[c").length; query += 1) {
        terminal.write("\u001b[?62;22c");
      }
    });
    const settle = async (what) => {
      const deadline = Date.now() + STARTUP_MS;
      while (!(output.includes("background") && Date.now() - lastWrite > SETTLE_MS)) {
        assert.ok(Date.now() < deadline, `${what}: ${JSON.stringify(output.slice(-3000))}`);
        await pause(50);
      }
    };
    try {
      await settle("no settled first frame");
      const settled = output.length;
      terminal.write("\u001b[D");
      await pause(SETTLE_MS * 2);
      await settle("no settled frame after the caret move");
      const moved = output.slice(settled);
      assert.ok(
        !moved.includes("\u001b[2J"),
        `caret move cleared the screen: ${JSON.stringify(moved)}`,
      );
    } finally {
      terminal.kill();
    }
  },
);
