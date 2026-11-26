import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";

const COLUMNS = 80;
const ROWS = 24;
const CTRL_C = "\u0003";
const LEAVE_ALT = "\u001b[?1049l";
const MOUSE_OFF = "\u001b[?1003l";
const SHOW_CURSOR = "\u001b[?25h";
/** A raw-mode Ctrl+C must end a run whose terminal stopped draining within this bound. */
const INTERRUPT_DEADLINE_MS = 3_000;
/** A live view stalled on a terminal that stopped draining fails closed within this bound. */
const STALL_FAILURE_DEADLINE_MS = 3_000;
/** How long a tiny live view may take to fill the deepest terminal queue (Linux pipes and ptys). */
const QUEUE_FILL_DEADLINE_MS = 60_000;
/** How long the reader stays away at startup; shorter than the writers' bounded wait. */
const STARTUP_STALL_MS = 400;
const TIMEOUT_MS = 30_000;
const CHILD = fileURLToPath(new URL("./stalled-output-pty-child.mjs", import.meta.url));

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const testOptions = Object.freeze({
  timeout: TIMEOUT_MS + 5_000,
  skip,
});
const fillOptions = Object.freeze({
  timeout: QUEUE_FILL_DEADLINE_MS + TIMEOUT_MS + 5_000,
  skip,
});

/** Milliseconds from the last frame that got through to the run's failure; NaN when either is missing. */
function stallElapsedMs(run) {
  const stalledAt = run.lastEvent("progress")?.at ?? Number.NaN;
  const endedAt = run.lastEvent("run-error")?.at ?? Number.NaN;
  return endedAt - stalledAt;
}

test("a run whose terminal stops draining fails closed within a bound", fillOptions, async (t) => {
  const run = await startChild(t, "live");
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  run.pause();
  // The run keeps painting until the terminal's queue is full, which takes as long as the
  // platform's queue is deep: the stall, and the bound, start at the last frame that got through.
  await run.until(
    () => !run.alive(),
    "the stalled run never ended",
    QUEUE_FILL_DEADLINE_MS + STALL_FAILURE_DEADLINE_MS,
  );
  assert.equal(run.lastEvent("run-error")?.code, "SYTUI_APP_FAILURE", run.summary());
  const elapsed = stallElapsedMs(run);
  t.diagnostic(`fail-closed-elapsed-ms=${elapsed} ${run.summary()}`);
  assert.ok(elapsed <= STALL_FAILURE_DEADLINE_MS, run.summary());

  // The terminal drains again only after the child is gone; the shell's termios
  // receipt must then be on the wire.
  run.resume();
  await run.until(() => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"), "no termios receipt");
  assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
});

test(
  "Ctrl+C ends an idle run whose terminal stopped draining and restores termios",
  testOptions,
  async (t) => {
    const run = await startChild(t, "idle");
    await run.until(() => run.lastEvent("ready") !== null, "the idle view never became ready");
    run.pause();
    writeFileSync(`${run.sidecar}.fill`, "");
    await run.until(() => run.lastEvent("filled") !== null, "the output queue never filled");
    assert.ok(run.alive(), "the child must be waiting on a full terminal");

    const sentAt = Date.now();
    run.write(CTRL_C);
    await run.until(() => !run.alive(), "Ctrl+C did not end the run", INTERRUPT_DEADLINE_MS);
    t.diagnostic(`ctrl-c-elapsed-ms=${Date.now() - sentAt} ${run.summary()}`);
    assert.ok(Date.now() - sentAt <= INTERRUPT_DEADLINE_MS);

    // Screen modes cannot reach a terminal that is not reading, but termios is
    // restored without waiting for output to drain.
    run.resume();
    await run.until(
      () => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"),
      "no termios receipt",
    );
    assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
  },
);

test(
  "Ctrl+C on a terminal that drains only in slow bursts restores every mode and exits cleanly",
  testOptions,
  async (t) => {
    const run = await startChild(t, "idle");
    await run.until(() => run.lastEvent("ready") !== null, "the idle view never became ready");
    run.pause();
    writeFileSync(`${run.sidecar}.fill`, "");
    await run.until(() => run.lastEvent("filled") !== null, "the output queue never filled");
    run.write(CTRL_C);
    // The run is already restoring while the reader is away.
    await sleep(500);
    // The reader returns for a moment, then leaves for longer than a single bounded control
    // write waits: the terminal is slow, never stopped, so every restoring write must outwait it.
    const deadline = Date.now() + TIMEOUT_MS;
    while (run.alive() && Date.now() < deadline) {
      run.resume();
      await sleep(30);
      run.pause();
      await sleep(400);
    }
    run.resume();
    await run.until(() => run.exitCode() !== null, "the shell never exited");
    assert.equal(run.lastEvent("run-error"), null, run.summary());
    assert.equal(run.exitCode(), 0, run.summary());
    for (const control of [MOUSE_OFF, SHOW_CURSOR, LEAVE_ALT]) {
      assert.ok(run.output().includes(control), `${JSON.stringify(control)} never arrived`);
    }
    assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
  },
);

test("Ctrl+C during a stalled write ends the run and restores termios", testOptions, async (t) => {
  const run = await startChild(t, "live");
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  run.pause();
  const sentAt = Date.now();
  run.write(CTRL_C);
  await run.until(() => !run.alive(), "Ctrl+C did not end the run", INTERRUPT_DEADLINE_MS);
  t.diagnostic(`ctrl-c-during-write-elapsed-ms=${Date.now() - sentAt}`);
  run.resume();
  await run.until(() => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"), "no termios receipt");
  assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
});

test(
  "a slow reader recovers and the run keeps repainting without Ctrl+C",
  testOptions,
  async (t) => {
    const run = await startChild(t, "live");
    await run.until(() => run.progress() >= 5, "the live view never made progress");
    run.pause();
    await sleep(100);
    run.resume();
    const resumed = run.progress();
    await run.until(
      () => run.progress() >= resumed + 10,
      "progress did not resume after the stall",
    );
    assert.ok(run.alive());
  },
);

test(
  "a reader that stalls through startup delays the run and never fails it",
  testOptions,
  async (t) => {
    const run = await startChild(t, "prefilled");
    // Paused at once: the child fills the terminal's queue, then starts against a full terminal.
    run.pause();
    await run.until(() => run.lastEvent("filled") !== null, "the output queue never filled");
    await sleep(STARTUP_STALL_MS);
    run.resume();
    await run.until(
      () => run.lastEvent("ready") !== null || !run.alive(),
      "the run neither became ready nor ended",
    );
    assert.equal(run.lastEvent("run-error"), null, run.summary());
    assert.ok(run.lastEvent("ready") !== null && run.alive(), run.summary());
    // The mouse lease was delivered once the reader drained.
    await run.until(() => run.output().includes("\u001b[?1003h"), "the mouse lease never arrived");
  },
);

async function startChild(t, mode) {
  assert.ok(nodePty, "node-pty is required");
  const directory = createOwnedDirectory("sytui-stalled-output-");
  t.after(() => removeOwnedDirectory(directory));
  const sidecar = join(directory, "sidecar.jsonl");
  const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
  const command = [
    "stty sane",
    "before=$(stty -g)",
    '"$SYTUI_TEST_STALL_NODE" "$SYTUI_TEST_STALL_CHILD"',
    "status=$?",
    "after=$(stty -g)",
    "if [ \"$before\" = \"$after\" ]; then printf 'SYTUI_PTY_TERMIOS_RESTORED:yes\\n'; else printf 'SYTUI_PTY_TERMIOS_RESTORED:no\\n'; fi",
    'exit "$status"',
  ].join("; ");
  const terminal = nodePty.spawn("sh", ["-c", command], {
    cols: COLUMNS,
    rows: ROWS,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      COLORTERM: "truecolor",
      TERM: "xterm-256color",
      SYTUI_TEST_STALL_SIDECAR: sidecar,
      SYTUI_TEST_STALL_MODE: mode,
      SYTUI_TEST_STALL_NODE: process.execPath,
      SYTUI_TEST_STALL_CHILD: CHILD,
    },
    name: "xterm-256color",
  });
  let output = "";
  let exited = false;
  let exitCode = null;
  terminal.onData((chunk) => {
    output += chunk;
  });
  terminal.onExit((event) => {
    exited = true;
    exitCode = event.exitCode;
  });
  const events = () => {
    try {
      return readFileSync(sidecar, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  const pid = () => events().find((event) => event.event === "pid")?.pid ?? null;
  const alive = () => {
    const childPid = pid();
    if (childPid === null) return !exited;
    try {
      process.kill(childPid, 0);
      return true;
    } catch {
      return false;
    }
  };
  t.after(() => {
    // A paused PTY would keep the shell and its child blocked on output.
    terminal.resume();
    const childPid = pid();
    if (childPid !== null && alive()) process.kill(childPid, "SIGKILL");
    if (!exited) terminal.kill("SIGKILL");
  });
  const run = {
    sidecar,
    output: () => output,
    events,
    alive,
    exitCode: () => exitCode,
    progress: () => events().filter((event) => event.event === "progress").length,
    lastEvent: (name) => events().findLast((event) => event.event === name) ?? null,
    summary: () => JSON.stringify({ events: events().slice(-6), tail: output.slice(-200) }),
    pause: () => terminal.pause(),
    resume: () => terminal.resume(),
    write: (text) => terminal.write(text),
    async until(condition, message, timeoutMs = TIMEOUT_MS) {
      const deadline = Date.now() + timeoutMs;
      while (!condition()) {
        if (Date.now() > deadline) throw new Error(`${message}: ${run.summary()}`);
        await sleep(20);
      }
    },
  };
  return run;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
