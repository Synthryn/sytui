import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadGuardedNodePty as loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const TIMEOUT_MS = 15_000;
const CHILD = fileURLToPath(new URL("./clipboard-pty-child.mjs", import.meta.url));
const OSC52 = "\u001b]52;c;Y29waWVk\u0007";
const RECEIPT = "\u001b]9;sytui-clipboard:";

const supported =
  supportsCanonicalNodeVersion(process.versions.node) &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const nodePty = supported ? await loadNodePty() : null;

const testOptions = Object.freeze({
  timeout: TIMEOUT_MS + 5_000,
  skip: supported ? false : "requires supported Node 22 darwin-arm64 PTY",
});

/** Run the child in a PTY and collect output until its in-band receipt arrives. */
function runUntilReceipt(extraEnv = {}) {
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: 40,
    rows: 6,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...process.env,
      COLORTERM: "truecolor",
      TERM: "xterm-256color",
      SYTUI_RENDERER: "cell",
      ...extraEnv,
    },
    name: "xterm-256color",
  });
  return new Promise((resolve, reject) => {
    let text = "";
    const deadline = setTimeout(() => {
      terminal.kill();
      reject(new Error(`no clipboard receipt: ${JSON.stringify(text.slice(-400))}`));
    }, TIMEOUT_MS);
    terminal.onData((chunk) => {
      text += chunk;
      const start = text.indexOf(RECEIPT);
      if (start < 0 || text.indexOf("\u0007", start) < 0) return;
      clearTimeout(deadline);
      terminal.kill();
      resolve(text);
    });
  });
}

test(
  "app.clipboard.write sends OSC 52 after the first frame and reports an unconfirmed write",
  testOptions,
  async () => {
    assert.ok(nodePty, "node-pty is required");
    const output = await runUntilReceipt();
    const clipboardAt = output.indexOf(OSC52);
    assert.ok(clipboardAt >= 0, "the clipboard sequence reached the terminal");
    // Cells are written one styled glyph at a time; the frame's text precedes the write.
    assert.ok(output.slice(0, clipboardAt).includes("q"), "the first frame precedes the write");
    const receiptStart = output.indexOf(RECEIPT) + RECEIPT.length;
    const receipt = JSON.parse(output.slice(receiptStart, output.indexOf("\u0007", receiptStart)));
    assert.deepEqual(receipt, { ok: true, transport: "osc52", acceptance: "unconfirmed" });
  },
);

test(
  "app.clipboard.write wraps OSC 52 in a tmux passthrough on a tmux route and says so",
  testOptions,
  async () => {
    assert.ok(nodePty, "node-pty is required");
    const output = await runUntilReceipt({
      TMUX: "/tmp/tmux-501/default,1,0",
      TERM: "tmux-256color",
    });
    assert.ok(
      output.includes("\u001bPtmux;\u001b\u001b]52;c;Y29waWVk\u0007\u001b\\"),
      "the sequence reaches tmux inside a DCS passthrough with its ESC doubled",
    );
    // Every OSC 52 on a tmux route sits inside the passthrough, behind its doubled ESC.
    assert.equal(output.split(OSC52).length, 2);
    assert.equal(output[output.indexOf(OSC52) - 1], "\u001b");
    const receiptStart = output.indexOf(RECEIPT) + RECEIPT.length;
    const receipt = JSON.parse(output.slice(receiptStart, output.indexOf("\u0007", receiptStart)));
    assert.deepEqual(receipt, { ok: true, transport: "osc52-tmux", acceptance: "unconfirmed" });
  },
);
