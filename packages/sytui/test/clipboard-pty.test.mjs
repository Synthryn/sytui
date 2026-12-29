import assert from "node:assert/strict";
import process from "node:process";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./clipboard-pty-child.mjs", import.meta.url));
const OSC52 = "\u001b]52;c;Y29waWVk\u0007";
const RECEIPT = "\u001b]9;sytui-clipboard:";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const testOptions = Object.freeze({
  skip,
});
// A test that hits its limit leaves its child running; nothing else would end it.
const live = new Set();
afterEach(() => {
  for (const terminal of live) terminal.kill();
  live.clear();
});

function runUntilReceipt(extraEnv = {}) {
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: 40,
    rows: 6,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    // Nothing of the invoking shell, so no variable names the terminal: with TERM=xterm-256color
    // it is one that may or may not take the write.
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      COLORTERM: "truecolor",
      TERM: "xterm-256color",
      SYTUI_RENDERER: "cell",
      ...extraEnv,
    },
    name: "xterm-256color",
  });
  live.add(terminal);
  return new Promise((resolve) => {
    let text = "";
    terminal.onData((chunk) => {
      text += chunk;
      const start = text.indexOf(RECEIPT);
      if (start < 0 || text.indexOf("\u0007", start) < 0) return;
      terminal.kill();
      resolve(text);
    });
  });
}

function receiptOf(output) {
  const start = output.indexOf(RECEIPT) + RECEIPT.length;
  return JSON.parse(output.slice(start, output.indexOf("\u0007", start)));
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
    assert.deepEqual(receiptOf(output), {
      ok: true,
      transport: "osc52",
      acceptance: "unconfirmed",
    });
  },
);

test(
  "app.clipboard.write sends OSC 52 plain and in a tmux passthrough on a tmux route and says so",
  testOptions,
  async () => {
    assert.ok(nodePty, "node-pty is required");
    const output = await runUntilReceipt({
      // A socket no tmux server listens on: the buffer route fails, so the passthrough is used even
      // when a real tmux server runs on this machine.
      TMUX: `/tmp/sytui-no-tmux-${process.pid}/default,1,0`,
      TERM: "tmux-256color",
    });
    assert.ok(
      output.includes("\u001bPtmux;\u001b\u001b]52;c;Y29waWVk\u0007\u001b\\"),
      "the sequence reaches tmux inside a DCS passthrough with its ESC doubled",
    );
    // tmux reads the plain form with `set-clipboard on` and forwards the wrapped one with
    // `allow-passthrough`: one of each, the wrapped one behind its doubled ESC.
    assert.equal(output.split(OSC52).length, 3);
    assert.notEqual(output[output.indexOf(OSC52) - 1], "\u001b");
    assert.equal(output[output.lastIndexOf(OSC52) - 1], "\u001b");
    assert.deepEqual(receiptOf(output), {
      ok: true,
      transport: "osc52-tmux",
      acceptance: "unconfirmed",
    });
  },
);
