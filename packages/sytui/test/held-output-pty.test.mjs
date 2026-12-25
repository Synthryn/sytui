import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./held-output-pty-child.mjs", import.meta.url));
const ENTER_ALT = "\u001b[?1049h";
const LEAVE_ALT = "\u001b[?1049l";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

async function start(t, mode, nodeOptions = []) {
  assert.ok(nodePty, "node-pty is required");
  const terminal = nodePty.spawn(process.execPath, [...nodeOptions, CHILD], {
    cols: 100,
    rows: 24,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: { ...process.env, TERM: "xterm-256color", SYTUI_TEST_HELD: mode },
    name: "xterm-256color",
  });
  const run = { output: "", exited: false };
  terminal.onData((chunk) => {
    run.output += chunk;
  });
  terminal.onExit(() => {
    run.exited = true;
  });
  t.after(() => {
    if (!run.exited) terminal.kill("SIGKILL");
  });
  return run;
}

async function seen(t, run, text) {
  await until(
    t.signal,
    () => run.output.includes(text),
    () => `${text} never appeared: ${JSON.stringify(run.output.slice(-600))}`,
  );
}

/** Nothing lands on the page; every text is on the screen the shell returns to. */
async function assertPrintedAfterTheScreen(t, run, texts) {
  for (const text of texts) {
    await until(
      t.signal,
      () => run.output.lastIndexOf(text) > run.output.lastIndexOf(LEAVE_ALT),
      () => `${text} is not after the screen: ${JSON.stringify(run.output.slice(-600))}`,
    );
  }
  const entered = run.output.indexOf(ENTER_ALT);
  const left = run.output.lastIndexOf(LEAVE_ALT);
  assert.ok(entered !== -1 && left > entered, "the alternate screen was not used and left");
  const page = run.output.slice(entered, left);
  for (const text of texts) {
    assert.ok(!page.includes(text), `${text} was painted on the page`);
  }
}

const ALL = ["held-log", "held-error", "held-stderr", "held-42-child"];

for (const [mode, ending] of [
  ["close", "the app closes"],
  ["exit", "the app calls process.exit()"],
  ["abort", "the process aborts"],
]) {
  test(`stdout and stderr stay off the page and are printed when ${ending}`, { skip }, async (t) => {
    const run = await start(t, mode);
    await assertPrintedAfterTheScreen(t, run, ALL);
  });
}

test("the report of a JavaScript heap exhaustion reaches the screen", { skip }, async (t) => {
  const run = await start(t, "oom", ["--max-old-space-size=32"]);
  await assertPrintedAfterTheScreen(t, run, ["heap out of memory"]);
});

test("a split footer takes stdout and stderr above itself while it runs", { skip }, async (t) => {
  const run = await start(t, "split");
  for (const text of ["held-log", "held-error", "held-stderr"]) await seen(t, run, text);
  assert.ok(!run.exited, "the rows arrived only at exit");
  const rows = ["held-log", "held-error", "held-stderr"].map((text) => run.output.indexOf(text));
  assert.deepEqual(rows, rows.toSorted((a, b) => a - b), "the rows are out of order");
});
