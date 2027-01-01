import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./waiting-input-pty-child.mjs", import.meta.url));
/** Ctrl+N: one byte and one event each. */
const KEY = "\u000e";
/** More than a terminal hands over at once, so that some must wait. */
const KEYS = 8000;

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** Types at the app until it has had its Ctrl+C, and returns what its console said meanwhile. */
async function typeAhead(t) {
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: 60,
    rows: 12,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: { ...process.env, TERM: "xterm-256color" },
    name: "xterm-256color",
  });
  let output = "";
  let exited = false;
  terminal.onData((chunk) => {
    output += chunk;
  });
  terminal.onExit(() => {
    exited = true;
  });
  t.after(() => {
    if (!exited) terminal.kill("SIGKILL");
  });
  const shown = () => JSON.stringify(output.slice(-600));
  await until(t.signal, () => output.includes("sytui-ready"), shown);
  terminal.write(KEY.repeat(KEYS));
  terminal.write("\u0003");
  await until(t.signal, () => exited, shown);
  const report = /sytui-report:(\{.*\})/u.exec(output)?.[1];
  assert.ok(report, `the app reported nothing: ${shown()}`);
  return JSON.parse(report);
}

test(
  "the console shows what a Ctrl+C waits behind, and nothing once it arrived",
  { skip },
  async (t) => {
    const { after, keys, stuck } = await typeAhead(t);

    assert.equal(keys, KEYS);
    const most = Math.max(...stuck.map((record) => record.waitingBytes));
    assert.ok(most > 1000, `at most ${most} bytes waited`);
    const oldest = Math.max(...stuck.map((record) => record.oldestMs ?? 0));
    assert.ok(oldest > 100, `the oldest waited ${oldest} ms`);
    const { waitingBytes, waitingEvents, oldestMs, held } = after;
    assert.deepEqual(
      { waitingBytes, waitingEvents, oldestMs, held },
      {
        waitingBytes: 0,
        waitingEvents: 0,
        oldestMs: null,
        held: false,
      },
    );
  },
);
