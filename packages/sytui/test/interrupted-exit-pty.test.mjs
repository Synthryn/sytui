import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./interrupted-exit-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const CTRL_C = "\u0003";
const TYPED = "abcdefghijklmnopqrst";
/** A terminal that answers this has the keyboard flags of `CSI = flags ; 1 u`. */
const KEYBOARD_QUESTION = "\u001b[?u";
const KEYBOARD_ANSWER = "\u001b[?0u";
/** The key closes the app as `exit()` does; the signal is raised again once the terminal is back. */
const ENDINGS = [
  ["Ctrl+C", 0],
  ["SIGTERM", 143],
];
/**
 * How long an app may take to end on a terminal that reads nothing. It takes itself for stuck,
 * waits for the terminal once more and drops what is left, which is some four seconds in all.
 */
const LIMIT_MS = 10_000;
/** Longer than the app waits before it takes itself for stuck, shorter than its exit. */
const STALL_MS = 1_000;
/** Ample for an app to start on a busy machine; one that hangs before it was told to end fails here. */
const START_LIMIT_MS = 60_000;
const KEYBOARD_FLAGS = new RegExp(String.raw`\x1b\[=(\d+);1u`, "gu");
const ALTERNATE = "1049";
const MODES = [ALTERNATE, "1000", "1002", "1003", "1004", "1006", "2004", "2026", "2031"];

/** Every value the keyboard flags were set to. */
const flags = (output) => [...output.matchAll(KEYBOARD_FLAGS)].map(([, value]) => value);

/** Runs the app under a shell that then reports its status, the line mode and unread keys. */
async function start(t, app) {
  assert.ok(nodePty, "node-pty is required");
  const directory = createOwnedDirectory("sytui-interrupted-exit-");
  const sidecar = join(directory, "events");
  writeFileSync(sidecar, "");
  const line = "$(stty -a | sed -e 's/-pendin//' -e 's/pendin//')";
  const script = [
    `before="${line}"`,
    '"$0" "$1"',
    'echo "status:$?."',
    `[ "$before" = "${line}" ] && echo "line mode:same" || echo "line mode:changed"`,
    "stty -icanon -echo min 0 time 2",
    'echo "left:$(dd bs=100 count=1 2>/dev/null | od -An -c)."',
  ].join("; ");
  const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
  const terminal = nodePty.spawn("/bin/sh", ["-c", script, process.execPath, CHILD], {
    cols: 60,
    rows: 12,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      APP: app,
      SIDECAR: sidecar,
    },
    name: "xterm-256color",
  });
  let output = "";
  let asked = false;
  terminal.onData((chunk) => {
    output += chunk;
    if (asked || !output.includes(KEYBOARD_QUESTION)) return;
    asked = true;
    terminal.write(KEYBOARD_ANSWER);
  });
  const exit = Promise.withResolvers();
  terminal.onExit(() => exit.resolve());
  const events = () => readFileSync(sidecar, "utf8").split("\n").slice(0, -1);
  const pid = () => Number(events()[0]?.slice("pid:".length));
  const alive = () => {
    try {
      return process.kill(pid(), 0);
    } catch {
      return false;
    }
  };
  t.after(async () => {
    // A paused terminal would keep the shell blocked on its output.
    terminal.resume();
    if (alive()) process.kill(pid(), "SIGKILL");
    terminal.kill("SIGKILL");
    await exit.promise;
    removeOwnedDirectory(directory);
  });
  const run = {
    terminal,
    events,
    alive,
    keys: () =>
      events()
        .filter((event) => event.startsWith("key:"))
        .map((event) => event.slice("key:".length))
        .join(""),
    end: (signal) => (signal === "Ctrl+C" ? terminal.write(CTRL_C) : process.kill(pid(), signal)),
    fill: () => writeFileSync(`${sidecar}.fill`, ""),
    output: () => output,
    until: (condition, missing) =>
      until(
        t.signal,
        condition,
        () => `${missing}: ${JSON.stringify([events(), output.slice(-600)])}`,
      ),
  };
  await run.until(
    () =>
      events().length > 0 &&
      (app === "start" || (flags(output).length > 0 && output.includes("keys:"))),
    "the app never drew",
  );
  return run;
}

/** The shell has the terminal again: every mode off, the cursor shown, the line mode as before. */
async function assertGivenBack(run, status) {
  await run.until(() => run.output().includes("left:"), "the shell never went on");
  const output = run.output();
  const shown = JSON.stringify(output.slice(-300));
  assert.ok(output.includes(`status:${status}.`), shown);
  assert.match(output, /line mode:same/u, shown);
  assert.ok(output.includes(`\u001b[?${ALTERNATE}h`), shown);
  for (const mode of MODES) {
    const on = output.lastIndexOf(`\u001b[?${mode}h`);
    assert.ok(on === -1 || output.lastIndexOf(`\u001b[?${mode}l`) > on, `mode ${mode}: ${shown}`);
  }
  assert.ok(output.lastIndexOf("\u001b[?25h") > output.lastIndexOf("\u001b[?25l"), shown);
  const keyboard = flags(output);
  // An app that ends while it starts may not have come to set them.
  assert.ok(["0", undefined].includes(keyboard.at(-1)), `keyboard ${keyboard.join()}: ${shown}`);
  assert.ok(output.includes("left:."), `the shell got keys: ${shown}`);
}

test(
  "Ctrl+C behind keys that a slow app works on ends it after the last of them",
  { skip },
  async (t) => {
    const run = await start(t, "slow");
    run.terminal.write(TYPED + CTRL_C);
    await assertGivenBack(run, 0);
    assert.equal(run.keys(), TYPED);
  },
);

/** The app has filled its terminal, which reads nothing, and may have more to write to it. */
async function startStopped(t, app) {
  const run = await start(t, app);
  run.terminal.pause();
  run.fill();
  const missing =
    app === "start"
      ? "did not turn raw mode on with its terminal full"
      : "did not fill its terminal";
  await until(
    AbortSignal.timeout(START_LIMIT_MS),
    () => run.events().includes("full"),
    () => `the app ${missing} within ${START_LIMIT_MS} ms: ${run.events().join()}`,
  );
  return run;
}

for (const app of ["start", "idle", "frame", "mouse"]) {
  for (const [signal, status] of ENDINGS) {
    test(`${signal} ends an app (${app}) whose terminal stopped reading`, { skip }, async (t) => {
      const run = await startStopped(t, app);
      run.end(signal);
      await until(
        AbortSignal.timeout(LIMIT_MS),
        () => !run.alive(),
        () => `${signal} did not end the app within ${LIMIT_MS} ms: ${run.events().join()}`,
      );
      run.terminal.resume();
      await run.until(() => run.output().includes("left:"), "the shell never went on");
      assert.ok(run.output().includes(`status:${status}.`), run.output().slice(-300));
      assert.match(run.output(), /line mode:same/u);
    });

    test(
      `${signal} gives back a terminal (${app}) that reads again while the app closes`,
      { skip },
      async (t) => {
        const run = await startStopped(t, app);
        run.end(signal);
        // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
        await new Promise((resolve) => setTimeout(resolve, STALL_MS));
        run.terminal.resume();
        await assertGivenBack(run, status);
      },
    );
  }
}

for (const { reads, begin } of [
  { reads: "reads", begin: start },
  { reads: "stopped reading", begin: startStopped },
]) {
  test(
    `SIGTERM sets the line mode back when the close takes too long, on a terminal that ${reads}`,
    { skip },
    async (t) => {
      const run = await begin(t, "late");
      run.end("SIGTERM");
      await run.until(() => !run.alive(), "the app never ended");
      run.terminal.resume();
      await run.until(() => run.output().includes("left:"), "the shell never went on");
      assert.ok(run.output().includes("status:143."), run.output().slice(-300));
      assert.match(run.output(), /line mode:same/u);
    },
  );
}
