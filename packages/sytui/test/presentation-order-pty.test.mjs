import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./presentation-order-pty-child.mjs", import.meta.url));

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

test(
  "a write queued behind an undecided frame does not hold back the frame before it",
  { skip, timeout: 30_000 },
  async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 40,
      rows: 8,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    let output = "";
    const exited = new Promise((resolve) => {
      terminal.onExit((event) => resolve(event.exitCode));
    });
    terminal.onData((chunk) => {
      output += chunk;
    });
    t.after(() => terminal.kill("SIGKILL"));
    const exitCode = await exited;
    const summary = JSON.stringify(output.slice(-600));
    assert.equal(exitCode, 0, summary);
    assert.ok(output.includes("SYTUI_ORDER_EXIT:closed"), summary);
    assert.ok(output.indexOf("SYTUI_FIRST_SETTLED") < output.indexOf("after-two"), summary);
  },
);
