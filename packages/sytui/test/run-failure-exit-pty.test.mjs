import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./run-failure-exit-pty-child.mjs", import.meta.url));
const LEAVE_ALT = "\u001b[?1049l";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

async function runInShell(t, env) {
  assert.ok(nodePty, "node-pty is required");
  const command = [
    "stty sane",
    "before=$(stty -g)",
    '"$SYTUI_TEST_RUN_NODE" "$SYTUI_TEST_RUN_CHILD"',
    "echo SYTUI_STATUS:$?:",
    'if [ "$before" = "$(stty -g)" ]; then echo SYTUI_TERMIOS:yes; else echo SYTUI_TERMIOS:no; fi',
  ].join("; ");
  const terminal = nodePty.spawn("sh", ["-c", command], {
    cols: 100,
    rows: 24,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...process.env,
      TERM: "xterm-256color",
      SYTUI_TEST_RUN_NODE: process.execPath,
      SYTUI_TEST_RUN_CHILD: CHILD,
      ...env,
    },
    name: "xterm-256color",
  });
  let output = "";
  terminal.onData((chunk) => {
    output += chunk;
  });
  t.after(() => terminal.kill("SIGKILL"));
  await until(
    t.signal,
    () => /SYTUI_TERMIOS:\w+/u.test(output),
    () => `the app never exited: ${JSON.stringify(output.slice(-400))}`,
  );
  return output;
}

/** The status is 1, the terminal is back, and the reason is on the screen the shell returns to. */
function assertReported(output, reason) {
  const summary = JSON.stringify(output.slice(-800));
  assert.ok(output.includes("SYTUI_STATUS:1:"), summary);
  assert.ok(output.includes("SYTUI_TERMIOS:yes"), `termios not restored: ${summary}`);
  const left = output.lastIndexOf(LEAVE_ALT);
  assert.ok(left !== -1, `the alternate screen was not left: ${summary}`);
  assert.ok(output.indexOf(reason, left) !== -1, `no reason after the screen: ${summary}`);
}

for (const [kind, reason] of [
  ["render", "boom in a render"],
  ["effect", "boom in an effect"],
  ["timer", "boom in a timer"],
  ["rejection", "boom in a promise"],
  ["bound", "exceeds 65536 elements"],
]) {
  for (const awaited of [false, true]) {
    const handle = awaited ? "awaited" : "dropped";
    test(`a ${kind} error ends run() with a reason, handle ${handle}`, { skip }, async (t) => {
      const output = await runInShell(t, {
        SYTUI_TEST_FAILURE: kind,
        SYTUI_TEST_AWAIT: awaited ? "1" : "0",
      });
      assertReported(output, reason);
    });
  }
}
