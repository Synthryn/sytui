import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import xterm from "@xterm/headless";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./native-split-footer-pty-child.mjs", import.meta.url));
const ROWS = 10;
const FOOTER_ROWS = 3;

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** Scrollback and screen rows of a terminal that was sent `output`. */
async function transcriptOf(output, cols, rows) {
  const terminal = new xterm.Terminal({ cols, rows, allowProposedApi: true });
  await new Promise((resolve) => terminal.write(output, resolve));
  const buffer = terminal.buffer.active;
  return Array.from({ length: buffer.length }, (_, row) =>
    buffer.getLine(row).translateToString(true),
  );
}

test(
  "a native-owned split footer prints rows above it and is left on screen at exit",
  { skip },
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
    const exitCode = await exited;
    const summary = JSON.stringify(output.slice(-600));
    assert.equal(exitCode, 0, summary);
    assert.ok(output.includes("SYTUI_SPLIT_EXIT:closed"), summary);
    assert.ok(!output.includes("\u001b[?1049h"), "the footer lives on the main screen");
    // The rows printed above land over the footer, in order, on the screen or in the scrollback.
    const transcript = await transcriptOf(output, 60, ROWS);
    const printed = transcript.indexOf("above-one");
    assert.deepEqual(
      transcript.slice(printed, printed + 3),
      ["above-one", "above-two", "footer-ready"],
      summary,
    );
    // Exit leaves the footer: nothing clears the screen or scrollback after it was drawn.
    const tail = output.slice(output.indexOf("footer-ready"));
    assert.ok(!tail.includes("\u001b[2J") && !tail.includes("\u001b[3J"), summary);
    assert.ok(tail.indexOf("above-two") < tail.indexOf("SYTUI_SPLIT_EXIT"), summary);
  },
);
