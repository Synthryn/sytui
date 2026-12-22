import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const TIMEOUT_MS = 20_000;
const CHILD = fileURLToPath(new URL("./native-split-footer-pty-child.mjs", import.meta.url));
const ROWS = 10;
const FOOTER_ROWS = 3;

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

test(
  "a native-owned split footer prints rows above it and is left on screen at exit",
  { timeout: TIMEOUT_MS + 5_000, skip },
  async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 60,
      rows: ROWS,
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
    const exitCode = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS, "timeout").unref()),
    ]);
    const summary = JSON.stringify(output.slice(-600));
    assert.equal(exitCode, 0, summary);
    assert.ok(output.includes("SYTUI_SPLIT_EXIT:closed"), summary);
    assert.ok(!output.includes("\u001b[?1049h"), "the footer lives on the main screen");
    // Frames are confined to the footer region.
    assert.ok(output.includes(`\u001b[${ROWS - FOOTER_ROWS + 1};${ROWS}r`), summary);
    assert.ok(output.indexOf("footer-ready") >= 0, summary);
    // Rows above the footer land after the footer exists, in order, above its region.
    const aboveRegion = `\u001b[1;${ROWS - FOOTER_ROWS}r`;
    const first = output.indexOf("above-one");
    const second = output.indexOf("above-two");
    assert.ok(output.lastIndexOf(aboveRegion, first) >= 0, summary);
    assert.ok(first > output.indexOf("footer-ready") && first < second, summary);
    // Exit leaves the footer: nothing clears the screen or scrollback after it was drawn.
    const tail = output.slice(output.indexOf("footer-ready"));
    assert.ok(!tail.includes("\u001b[2J") && !tail.includes("\u001b[3J"), summary);
    assert.ok(tail.indexOf("above-two") < tail.indexOf("SYTUI_SPLIT_EXIT"), summary);
  },
);
