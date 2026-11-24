import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./idle-caret-pty-child.mjs", import.meta.url));
const STARTUP_MS = 30_000;
const SETTLE_MS = 800;
const IDLE_MS = 3_000;

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "a focused text field writes nothing while the screen is idle",
  {
    timeout: STARTUP_MS + IDLE_MS + 10_000,
    skip,
  },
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
      // The first frame no longer waits for the startup probes, which follow it. A terminal ends a
      // probe by answering the DA1 that trails its query; the idle window starts after that.
      for (let query = 1; query < chunk.split("\u001b[c").length; query += 1) {
        terminal.write("\u001b[?62;22c");
      }
    });
    try {
      const deadline = Date.now() + STARTUP_MS;
      while (!(output.includes("caret-ready") && Date.now() - lastWrite > SETTLE_MS)) {
        assert.ok(
          Date.now() < deadline,
          `no settled first frame: ${JSON.stringify(output.slice(-300))}`,
        );
        await pause(50);
      }
      const settled = output.length;
      await pause(IDLE_MS);
      assert.equal(JSON.stringify(output.slice(settled)), '""', "bytes written while idle");
    } finally {
      terminal.kill();
    }
  },
);
