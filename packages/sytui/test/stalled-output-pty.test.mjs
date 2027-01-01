import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";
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
const VERSION_QUESTION = "\u001b[>q";
/** Longer than every bounded wait of a run: the exit controls and a queued terminal command. */
const LONG_STALL_MS = 6_000;
/** Longer than the 10 s that a request waits for room in the native queue when nothing moves. */
const STALL_PAST_QUEUE_LIMIT_MS = 12_000;
/** Inside the 5 s a suspend waits for the terminal, and well past it. */
const STALL_WITHIN_SUSPEND_LIMIT_MS = 1_500;
const STALL_PAST_SUSPEND_LIMIT_MS = 8_000;
/** How long the reader stays away at startup. */
const STARTUP_STALL_MS = 400;
const CHILD = fileURLToPath(new URL("./stalled-output-pty-child.mjs", import.meta.url));

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

test("a terminal that stops reading during a storm pauses the run", { skip }, async (t) => {
  const run = await startChild(t, "live");
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  await stall(run);
  // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
  await sleep(LONG_STALL_MS);
  assert.ok(run.alive(), run.summary());
  run.resume();
  const resumed = run.progress();
  await run.until(
    () => run.progress() >= resumed + 10 || !run.alive(),
    "progress did not resume after the stall",
  );
  assert.equal(run.lastEvent("run-error"), null, run.summary());
  assert.ok(run.alive(), run.summary());
});

test("a terminal that stops reading outlasts a full native queue", { skip }, async (t) => {
  const run = await startChild(t, "storm");
  await run.until(() => run.progress() >= 5, "the storm never started");
  run.pause();
  // Whole screens, so that the terminal takes no more at once and not only after seconds.
  for (let round = 0; round < 20; round += 1) {
    run.resize(COLUMNS - (round % 2), ROWS);
    // lint-tests-allow no-real-sleep: resizes closer together would be one
    await sleep(100);
  }
  // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
  await sleep(STALL_PAST_QUEUE_LIMIT_MS);
  assert.ok(run.alive(), run.summary());
  const asked = run.progress();
  run.resume();
  // A new size paints every row again, so its number stands in the output as a whole.
  run.resize(COLUMNS, ROWS);
  const isNew = ([, tick]) => Number(tick) > asked;
  await run.until(
    () => [...run.output().matchAll(/tick (\d{6})/gu)].some(isNew) || !run.alive(),
    "no new frame came after the stall",
  );
  assert.equal(run.lastEvent("run-error"), null, run.summary());
  assert.ok(run.alive(), run.summary());
});

test("suspend and resume outwait a short stall", { skip }, async (t) => {
  const run = await startChild(t, "live");
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  await stall(run);
  const before = run.output().length;
  run.signal("SIGTSTP");
  // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
  await sleep(STALL_WITHIN_SUSPEND_LIMIT_MS);
  assert.ok(run.alive(), run.summary());
  run.resume();
  await suspendedThenContinued(run, before);
});

test("a suspend past its limit is dropped and the next one works", { skip }, async (t) => {
  const run = await startChild(t, "live");
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  await stall(run);
  const stalled = run.output().length;
  run.signal("SIGTSTP");
  // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
  await sleep(STALL_PAST_SUSPEND_LIMIT_MS);
  assert.ok(run.alive(), run.summary());
  const resumed = run.progress();
  run.resume();
  await run.until(
    () => run.progress() >= resumed + 10 || !run.alive(),
    "the app did not keep running after the dropped suspend",
  );
  assert.ok(run.alive(), run.summary());
  assert.equal(run.output().indexOf(LEAVE_ALT, stalled), -1, "the dropped suspend still ran");
  const before = run.output().length;
  run.signal("SIGTSTP");
  await suspendedThenContinued(run, before);
});

/** The screen is released after `before`, and SIGCONT brings the frames back. */
async function suspendedThenContinued(run, before) {
  await run.until(
    () => run.output().indexOf(LEAVE_ALT, before) !== -1 || !run.alive(),
    "suspending never released the screen",
  );
  assert.ok(run.alive(), run.summary());
  const suspended = run.progress();
  await run.until(() => {
    run.signal("SIGCONT");
    return run.progress() >= suspended + 10 || !run.alive();
  }, "progress did not resume after suspend");
  assert.equal(run.lastEvent("run-error"), null, run.summary());
  assert.ok(run.alive(), run.summary());
}

test("SYTUI_WRITE_RETRY_MS ends a run whose terminal stops reading", { skip }, async (t) => {
  const run = await startChild(t, "live", { SYTUI_WRITE_RETRY_MS: "500" });
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  run.pause();
  await run.until(() => !run.alive(), "the stalled run never ended");
  assert.equal(run.lastEvent("run-error")?.code, "SYTUI_APP_FAILURE", run.summary());

  // The terminal drains again only after the child is gone; the shell's termios
  // receipt must then be on the wire.
  run.resume();
  await run.until(() => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"), "no termios receipt");
  assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
});

test(
  "Ctrl+C ends an idle run whose terminal stopped draining and restores termios",
  { skip },
  async (t) => {
    const run = await startChild(t, "idle");
    await run.until(() => run.lastEvent("ready") !== null, "the idle view never became ready");
    run.pause();
    writeFileSync(`${run.sidecar}.fill`, "");
    await run.until(() => run.lastEvent("filled") !== null, "the output queue never filled");
    assert.ok(run.alive(), "the child must be waiting on a full terminal");

    run.write(CTRL_C);
    await run.until(() => !run.alive(), "Ctrl+C did not end the run");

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
  "an app that closes while its terminal drains only in slow bursts restores every mode",
  { skip },
  async (t) => {
    const run = await startChild(t, "quit");
    await run.until(() => run.lastEvent("ready") !== null, "the view never became ready");
    run.pause();
    writeFileSync(`${run.sidecar}.fill`, "");
    await run.until(() => run.lastEvent("filled") !== null, "the output queue never filled");
    writeFileSync(`${run.sidecar}.quit`, "");
    // The reader returns for a moment, then leaves for longer than one bounded control write
    // waits: the terminal is slow, never stopped, so every restoring write must outwait it.
    while (run.alive() && !t.signal.aborted) {
      // lint-tests-allow no-real-sleep: outlasts the bounded control write, a deadline that reports nothing
      await sleep(400);
      const read = run.output().length;
      run.resume();
      await run.until(() => run.output().length > read || !run.alive(), "nothing was drained");
      run.pause();
    }
    run.resume();
    await run.until(() => run.exitCode() !== null, "the shell never exited");
    assert.equal(run.lastEvent("run-error"), null, run.summary());
    assert.ok(run.lastEvent("closed") !== null, run.summary());
    assert.equal(run.exitCode(), 0, run.summary());
    for (const control of [MOUSE_OFF, SHOW_CURSOR, LEAVE_ALT]) {
      assert.ok(run.output().includes(control), `${JSON.stringify(control)} never arrived`);
    }
    assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
  },
);

test("Ctrl+C during a stalled write ends the run and restores termios", { skip }, async (t) => {
  const run = await startChild(t, "live");
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  await stall(run);
  run.write(CTRL_C);
  await run.until(() => !run.alive(), "Ctrl+C did not end the run");
  assert.equal(run.lastEvent("run-error"), null, run.summary());
  run.resume();
  await run.until(() => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"), "no termios receipt");
  assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
});

test("Ctrl+C ends a run stalled on the pixel route and restores termios", { skip }, async (t) => {
  // With the opt-in, a terminal that names itself tmux gets pictures without a further question.
  const run = await startChild(
    t,
    "live",
    {
      TMUX: "/nonexistent/sytui,1,0",
      SYTUI_RENDERER: "kitty",
      SYTUI_TEST_STALL_PIXELS: "1",
    },
    "\u001bP>|tmux 3.8a\u001b\\\u001b[?1;2c",
  );
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  assert.ok(run.output().includes("\u001b_G"), "no picture was drawn");
  await stall(run);
  run.write(CTRL_C);
  await run.until(() => !run.alive(), "Ctrl+C did not end the run");
  assert.equal(run.lastEvent("run-error"), null, run.summary());
  run.resume();
  await run.until(() => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"), "no termios receipt");
  assert.ok(run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"), "termios was not restored");
});

test("a slow reader recovers and the run keeps repainting without Ctrl+C", { skip }, async (t) => {
  const run = await startChild(t, "live");
  await run.until(() => run.progress() >= 5, "the live view never made progress");
  run.pause();
  // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
  await sleep(100);
  run.resume();
  const resumed = run.progress();
  await run.until(() => run.progress() >= resumed + 10, "progress did not resume after the stall");
  assert.ok(run.alive());
});

test(
  "a reader that stalls through startup delays the run and never fails it",
  { skip },
  async (t) => {
    const run = await startChild(t, "prefilled");
    // Paused at once: the child fills the terminal's queue, then starts against a full terminal.
    run.pause();
    await run.until(() => run.lastEvent("filled") !== null, "the output queue never filled");
    // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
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

for (const { session, environment } of [
  { session: "", environment: {} },
  {
    session: " and its session takes no signal",
    environment: { SYTUI_TEST_STALL_REFUSES_SIGNALS: "1" },
  },
]) {
  test(
    `Ctrl+C ends a start whose terminal does not read${session}, and restores termios`,
    { skip },
    async (t) => {
      const run = await startChild(t, "blocked", environment);
      run.pause();
      await run.until(() => run.lastEvent("raw") !== null, "the run never started");
      run.write(CTRL_C);
      await run.until(() => !run.alive(), "Ctrl+C did not end the start");
      assert.equal(run.lastEvent("run-error"), null, run.summary());
      assert.equal(run.lastEvent("ready"), null, "the start was over");
      assert.ok(run.lastEvent("closed") !== null, run.summary());
      run.resume();
      await run.until(
        () => run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:"),
        "no termios receipt",
      );
      assert.ok(
        run.output().includes("SYTUI_PTY_TERMIOS_RESTORED:yes"),
        "termios was not restored",
      );
    },
  );
}

/** Stops reading and forces full frames until one no longer fits the terminal's queue. */
async function stall(run) {
  run.pause();
  let settled = -1;
  for (let round = 0; settled !== run.progress(); round += 1) {
    settled = run.progress();
    run.resize(COLUMNS - (round % 2), ROWS);
    // lint-tests-allow no-real-sleep: a run that paints nothing for this long is stalled
    await sleep(500);
  }
}

/** `versionAnswer` is what the terminal answers once when it is asked for its version. */
async function startChild(t, mode, environment = {}, versionAnswer = null) {
  assert.ok(nodePty, "node-pty is required");
  const directory = createOwnedDirectory("sytui-stalled-output-");
  const sidecar = join(directory, "sidecar.jsonl");
  const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
  const command = [
    // Linux takes more output once a full terminal stops processing it, as the start makes it do.
    mode === "blocked" ? "stty sane -opost" : "stty sane",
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
      ...environment,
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
  let named = versionAnswer === null;
  terminal.onData((chunk) => {
    output += chunk;
    if (named || !output.includes(VERSION_QUESTION)) return;
    named = true;
    terminal.write(versionAnswer);
  });
  const exit = Promise.withResolvers();
  terminal.onExit((event) => {
    exited = true;
    exitCode = event.exitCode;
    exit.resolve();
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
  t.after(async () => {
    // A paused PTY would keep the shell and its child blocked on output.
    terminal.resume();
    const childPid = pid();
    if (childPid !== null && alive()) process.kill(childPid, "SIGKILL");
    if (!exited) terminal.kill("SIGKILL");
    // The child writes its sidecar until it is gone.
    await exit.promise;
    removeOwnedDirectory(directory);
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
    resize: (columns, rows) => terminal.resize(columns, rows),
    signal: (name) => process.kill(pid(), name),
    resume: () => terminal.resume(),
    write: (text) => terminal.write(text),
    until: (condition, message) => until(t.signal, condition, () => `${message}: ${run.summary()}`),
  };
  return run;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
