import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./selection-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const testOptions = Object.freeze({
  timeout: 40_000,
  skip,
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(t, session, predicate, describe) {
  await until(
    t.signal,
    () => {
      assert.equal(session.exited, null, `the app exited: ${session.output.slice(-300)}`);
      return predicate();
    },
    describe,
  );
}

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

test("a mouse text selection repaints through native-owned output", testOptions, async (t) => {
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
      t,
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
      t,
      session,
      () => sgrParameters(session.output.slice(before)).includes("7"),
      () => `no selection repaint: ${JSON.stringify(session.output.slice(before, before + 400))}`,
    );
  } finally {
    terminal.kill();
  }
});
