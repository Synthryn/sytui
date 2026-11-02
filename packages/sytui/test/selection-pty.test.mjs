import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./selection-pty-child.mjs", import.meta.url));
const supported =
  supportsCanonicalNodeVersion(process.versions.node) &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const nodePty = supported ? await loadNodePty() : null;
const testOptions = Object.freeze({
  timeout: 20_000,
  skip: supported ? false : "requires supported Node 22 darwin-arm64 PTY",
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every SGR parameter written in `text`. */
function sgrParameters(text) {
  const parameters = [];
  let index = text.indexOf("\u001b[");
  while (index >= 0) {
    const end = text.indexOf("m", index);
    const body = end < 0 ? "" : text.slice(index + 2, end);
    if (/^[0-9;]*$/u.test(body)) parameters.push(...body.split(";"));
    index = text.indexOf("\u001b[", index + 2);
  }
  return parameters;
}

test("a mouse text selection repaints through native-owned output", testOptions, async () => {
  assert.ok(nodePty, "node-pty is required");
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: 40,
    rows: 4,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: { ...process.env, COLORTERM: "truecolor", TERM: "xterm-256color", SYTUI_RENDERER: "cell" },
    name: "xterm-256color",
  });
  let output = "";
  let exited = null;
  terminal.onData((chunk) => {
    output += chunk;
  });
  terminal.onExit((event) => {
    exited = event;
  });
  try {
    await sleep(1_500);
    assert.ok(output.includes("w"), "the first frame was written");
    const before = output.length;
    // Press on "selectable", drag across "words", release.
    terminal.write("\u001b[<0;1;1M");
    await sleep(100);
    terminal.write("\u001b[<32;16;1M");
    await sleep(100);
    terminal.write("\u001b[<0;16;1m");
    await sleep(1_000);
    assert.equal(exited, null, `the app kept running: ${output.slice(-300)}`);
    const repaint = output.slice(before);
    // The selected cells are repainted with the selection style (reverse video).
    assert.ok(sgrParameters(repaint).includes("7"), JSON.stringify(repaint.slice(0, 400)));
  } finally {
    terminal.kill();
  }
});
