import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadGuardedNodePty as loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./selection-pty-child.mjs", import.meta.url));
const supported =
  supportsCanonicalNodeVersion(process.versions.node) &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const nodePty = supported ? await loadNodePty() : null;
const testOptions = Object.freeze({
  timeout: 40_000,
  skip: supported ? false : "requires supported Node 22 darwin-arm64 PTY",
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const WAIT_MS = 15_000;

/**
 * Resolve once `predicate()` holds. Rejects when the child exits first or after
 * WAIT_MS, with `describe()` as the message.
 */
async function waitFor(session, predicate, describe) {
  const deadline = Date.now() + WAIT_MS;
  while (!predicate()) {
    assert.equal(session.exited, null, `the app exited: ${session.output.slice(-300)}`);
    assert.ok(Date.now() <= deadline, describe());
    await sleep(10);
  }
}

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
  const session = { output: "", exited: null };
  terminal.onData((chunk) => {
    session.output += chunk;
  });
  terminal.onExit((event) => {
    session.exited = event;
  });
  try {
    // The frame is painted cell by cell, then mouse reporting is enabled.
    await waitFor(
      session,
      () => session.output.includes("\u001b[?1006h"),
      () => `the first frame was not written: ${JSON.stringify(session.output.slice(-300))}`,
    );
    const before = session.output.length;
    // Press on "selectable", drag across "words", release.
    terminal.write("\u001b[<0;1;1M");
    await sleep(100);
    terminal.write("\u001b[<32;16;1M");
    await sleep(100);
    terminal.write("\u001b[<0;16;1m");
    // The selected cells are repainted with the selection style (reverse video).
    await waitFor(
      session,
      () => sgrParameters(session.output.slice(before)).includes("7"),
      () => `no selection repaint: ${JSON.stringify(session.output.slice(before, before + 400))}`,
    );
  } finally {
    terminal.kill();
  }
});
