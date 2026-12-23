import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./idle-caret-pty-child.mjs", import.meta.url));
const SETTLE_MS = 800;
const IDLE_MS = 3_000;

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "a focused text field writes nothing while the screen is idle",
  {
    skip,
  },
  async (t) => {
    const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 80,
      rows: 12,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...inherited, COLORTERM: "truecolor", TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    let output = "";
    let answered = 0;
    let lastWrite = Date.now();
    terminal.onData((chunk) => {
      output += chunk;
      lastWrite = Date.now();
      // Startup probes follow the first frame, and each ends when the terminal answers the DA1
      // trailing its query, so the idle window must not start before those answers.
      // Counted over all output: a query can be split across two chunks.
      for (; answered < output.split("\u001b[c").length - 1; answered += 1) {
        terminal.write("\u001b[?62;22c");
      }
    });
    try {
      await until(
        t.signal,
        () => output.includes("caret-ready") && Date.now() - lastWrite > SETTLE_MS,
        () => `no settled first frame: ${JSON.stringify(output.slice(-300))}`,
      );
      const settled = output.length;
      // lint-tests-allow no-real-sleep: silence can only be observed over a window; load never adds idle writes
      await pause(IDLE_MS);
      assert.equal(JSON.stringify(output.slice(settled)), '""', "bytes written while idle");
    } finally {
      terminal.kill();
    }
  },
);
