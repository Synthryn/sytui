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
  // Under a shell, as a user runs it: a process that leads the terminal's session takes the
  // terminal with it when it dies, and nothing can be printed afterwards.
  const script = '"$0" "$@"; sleep 1; stty -a; sleep 1';
  const terminal = nodePty.spawn(
    "/bin/sh",
    ["-c", script, process.execPath, ...nodeOptions, CHILD],
    {
      cols: 100,
      rows: 24,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...process.env, TERM: "xterm-256color", SYTUI_TEST_HELD: mode },
      name: "xterm-256color",
    },
  );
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
      () =>
        run.output.includes(LEAVE_ALT) &&
        run.output.lastIndexOf(text) > run.output.lastIndexOf(LEAVE_ALT),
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

const STDERR = ["held-error", "held-stderr", "held-42-child"];
const ALL = ["held-log", ...STDERR];

for (const [mode, ending] of [
  ["close", "the app closes"],
  ["exit", "the app calls process.exit()"],
]) {
  test(
    `stdout and stderr stay off the page and are printed when ${ending}`,
    { skip },
    async (t) => {
      const run = await start(t, mode);
      await assertPrintedAfterTheScreen(t, run, ALL);
    },
  );
}

// stdout is held in the process itself and dies with it; stderr is held outside.
test("stderr reaches the restored screen when the process aborts", { skip }, async (t) => {
  const run = await start(t, "abort");
  await assertPrintedAfterTheScreen(t, run, [...STDERR, "Native stack trace"]);
});

// Nothing in the process can act on SIGKILL: the holder alone gives the terminal back.
test("a killed app leaves no mode on and the line mode as it was", { skip }, async (t) => {
  const run = await start(t, "kill");
  await assertPrintedAfterTheScreen(t, run, STDERR);
  await until(
    t.signal,
    () => run.exited,
    () => "no exit",
  );
  const restored = run.output.slice(run.output.lastIndexOf(LEAVE_ALT));
  for (const off of ["[?1003l", "[?2004l", "[?25h"]) {
    assert.ok(run.output.includes(`\u001b${off}`), `${off} was not written`);
  }
  for (const flag of ["icanon", "isig", "echo", "icrnl", "opost"]) {
    assert.match(restored, new RegExp(`(^|\\s)${flag}(\\s|$)`, "m"), `${flag} is off`);
  }
});

test("the report of a JavaScript heap exhaustion reaches the screen", { skip }, async (t) => {
  const run = await start(t, "oom", ["--max-old-space-size=32"]);
  await assertPrintedAfterTheScreen(t, run, ["heap out of memory"]);
});

test("suspending gives stderr back, and resuming holds it again", { skip }, async (t) => {
  const run = await start(t, "suspend");
  await until(
    t.signal,
    () => run.exited,
    () => `no exit: ${JSON.stringify(run.output.slice(-600))}`,
  );
  const left = run.output.indexOf(LEAVE_ALT);
  const entered = run.output.indexOf(ENTER_ALT, left);
  assert.ok(left !== -1 && entered > left, "the screen was not left and entered again");
  for (const text of ["held-log", "held-stderr", "while-suspended"]) {
    const at = run.output.indexOf(text);
    assert.ok(at > left && at < entered, `${text} is not on the shell's screen`);
  }
  const after = run.output.indexOf("held-after-resume");
  assert.ok(after > run.output.lastIndexOf(LEAVE_ALT), "held-after-resume was painted on the page");
});

async function heldPid(t, run) {
  await until(
    t.signal,
    () => /held-pid-\d+\./.test(run.output),
    () => `no pid: ${JSON.stringify(run.output.slice(-600))}`,
  );
  return Number(/held-pid-(\d+)\./.exec(run.output)[1]);
}

const ROWS = ["held-log", "held-error", "held-stderr"];

function assertInOrder(run, texts) {
  const rows = texts.map((text) => run.output.indexOf(text));
  assert.deepEqual(
    rows,
    rows.toSorted((a, b) => a - b),
    "the rows are out of order",
  );
}

test("a split footer takes stdout and stderr above itself while it runs", { skip }, async (t) => {
  const run = await start(t, "split");
  // The app runs until it is told to end, so rows printed only at its exit never arrive.
  const pid = await heldPid(t, run);
  for (const text of ROWS) await seen(t, run, text);
  assertInOrder(run, ROWS);
  process.kill(pid, "SIGUSR2");
  await until(
    t.signal,
    () => run.exited,
    () => "no exit",
  );
  assert.equal(run.output.split("held-log").length, 2, "a row was printed again at exit");
});

test("rows written just before process.exit() reach a split footer", { skip }, async (t) => {
  const run = await start(t, "split-exit");
  for (const text of [...ROWS, "held-unfinished"]) await seen(t, run, text);
  assertInOrder(run, [...ROWS, "held-unfinished"]);
});

// A child that outlives the app keeps its stderr open.
test("a crash gives the terminal back while a child still runs", { skip }, async (t) => {
  const run = await start(t, "survivor");
  await assertPrintedAfterTheScreen(t, run, ["held-error", "held-stderr", "held-pid-"]);
  const pid = await heldPid(t, run);
  assert.ok(process.kill(pid, 0), "the child ended first, so this proves nothing");
  process.kill(pid, "SIGKILL");
});
