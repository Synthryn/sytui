import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import xterm from "@xterm/headless";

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
/** The questions of an app that a plain terminal answers. */
const QUESTIONS = new RegExp(
  String.raw`\x1b\[(?:\?u|5n|\??6n|c|>q|\?(?<mode>\d+)\$p)|\x1b\](?<color>1[0-2]);\?`,
  "gu",
);
const ANSWERS = {
  "\u001b[?u": KEYBOARD_ANSWER,
  "\u001b[5n": "\u001b[0n",
  "\u001b[6n": "\u001b[1;1R",
  "\u001b[?6n": "\u001b[?1;1R",
  "\u001b[c": "\u001b[?62;22c",
  "\u001b[>q": "\u001bP>|plain(1)\u001b\\",
};
const answerTo = ({ 0: question, groups: { mode, color } }) => {
  if (mode) return `\u001b[?${mode};2$y`;
  return color ? `\u001b]${color};rgb:1111/2222/3333\u001b\\` : ANSWERS[question];
};
/** How late a terminal answers that got slow. */
const ANSWER_DELAYS_MS = [0, 100, 400];
/** Such a terminal is away for so long, and its answers still come in the time an ending app has. */
const PAUSE_MS = 500;
/** The key closes the app as `exit()` does; the signal is raised again once the terminal is back. */
const ENDINGS = [
  ["Ctrl+C", 0],
  ["SIGTERM", 143],
];
/** An app that waits for its terminal at its start must not be left behind by a closed window. */
const WITH_HANGUP = [...ENDINGS, ["SIGHUP", 129]];
const EVERY_ENDING = [...WITH_HANGUP, ["exit()", 0]];
const ENDINGS_OF = { start: WITH_HANGUP, queue: EVERY_ENDING, "queue-footer": EVERY_ENDING };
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

/**
 * Runs the app under a shell that then reports its status, the line mode and unread keys. The
 * terminal answers the keyboard question alone and at once, or everything `answersAfter` ms late;
 * the shell then waits longer for keys than an answer takes.
 *
 * Linux takes more output once a full terminal turns to raw mode. The terminal of `start` is in
 * that mode from the outset, so that it takes nothing at all; one that answers must have been asked.
 */
async function start(t, app, answersAfter, ownEnding = false) {
  assert.ok(nodePty, "node-pty is required");
  const directory = createOwnedDirectory("sytui-interrupted-exit-");
  const sidecar = join(directory, "events");
  writeFileSync(sidecar, "");
  const line = "$(stty -a | sed -e 's/-pendin//' -e 's/pendin//')";
  const script = [
    app === "start" && answersAfter === undefined ? "stty raw isig -echo" : ":",
    `before="${line}"`,
    '"$0" "$1"',
    'echo "status:$?."',
    `[ "$before" = "${line}" ] && echo "line mode:same" || echo "line mode:changed"`,
    `stty -icanon -echo min 0 time ${answersAfter === undefined ? 2 : 10}`,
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
      OWN_ENDING: ownEnding ? "1" : "",
    },
    name: "xterm-256color",
  });
  let output = "";
  let asked = false;
  let read = 0;
  const answers = new Set();
  const answerAll = () => {
    QUESTIONS.lastIndex = read;
    for (const question of output.matchAll(QUESTIONS)) {
      read = question.index + question[0].length;
      const timer = setTimeout(() => {
        answers.delete(timer);
        terminal.write(answerTo(question));
      }, answersAfter);
      answers.add(timer);
    }
  };
  terminal.onData((chunk) => {
    output += chunk;
    if (answersAfter !== undefined) return answerAll();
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
    for (const timer of answers) clearTimeout(timer);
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
    end: (how) => {
      if (how === "Ctrl+C") terminal.write(CTRL_C);
      else process.kill(pid(), how === "exit()" ? "SIGUSR2" : how);
    },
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
async function assertGivenBack(run, status, app) {
  await run.until(() => run.output().includes("left:"), "the shell never went on");
  const output = run.output();
  const shown = JSON.stringify(output.slice(-300));
  assert.ok(output.includes(`status:${status}.`), shown);
  assert.match(output, /line mode:same/u, shown);
  assert.ok(
    output.includes("left:."),
    `the shell got keys: ${output.slice(output.lastIndexOf("left:"))} ${shown}`,
  );
  // An app that was ended before its terminal took anything has nothing to give back.
  if (app === "start" && !output.includes("\u001b")) return;
  assert.equal(output.includes(`\u001b[?${ALTERNATE}h`), app !== "queue-footer", shown);
  for (const mode of MODES) {
    const on = output.lastIndexOf(`\u001b[?${mode}h`);
    assert.ok(on === -1 || output.lastIndexOf(`\u001b[?${mode}l`) > on, `mode ${mode}: ${shown}`);
  }
  assert.ok(output.lastIndexOf("\u001b[?25h") > output.lastIndexOf("\u001b[?25l"), shown);
  const keyboard = flags(output);
  // An app that ends while it starts may not have come to set them.
  assert.ok(["0", undefined].includes(keyboard.at(-1)), `keyboard ${keyboard.join()}: ${shown}`);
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
async function startStopped(t, app, answersAfter, ownEnding) {
  const run = await start(t, app, answersAfter, ownEnding);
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

for (const app of ["start", "idle", "frame", "mouse", "queue", "queue-footer"]) {
  for (const [signal, status] of ENDINGS_OF[app] ?? ENDINGS) {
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
        await assertGivenBack(run, status, app);
      },
    );
  }
}

/** The size the terminal changes to while it is stopped, and after how many keys. */
const [COLUMNS, ROWS] = [50, 10];
const RESIZED_AT = 4;
/**
 * What a user does before giving up, each on its own, and what the app is told of it. Before the
 * first frame a click is on nothing.
 */
const INPUTS = [
  ["a", "key:a"],
  ["b", "key:b"],
  ["\u001b", "key:Escape"],
  ["\u001b[200~pasted\u001b[201~", "paste:pasted"],
  ["\u001b[<0;2;1M\u001b[<0;2;1m", "mouse"],
  ["c", "key:c"],
];

for (const app of ["start", "idle", "frame", "queue", "queue-footer"]) {
  test(
    `an app (${app}) that handles Ctrl+C itself gets all input in order while its terminal is stopped`,
    { skip },
    async (t) => {
      const run = await startStopped(t, app, undefined, true);
      const inputs = INPUTS.filter(([, told]) => app !== "start" || told !== "mouse");
      const got = () => run.events().filter((event) => INPUTS.some(([, told]) => told === event));
      for (const [bytes, told] of INPUTS) {
        run.terminal.write(bytes);
        if (!inputs.some(([, expected]) => expected === told)) continue;
        await until(
          AbortSignal.timeout(LIMIT_MS),
          () => got().includes(told),
          () => `the app was not told of ${told}: ${run.events().join()}`,
        );
      }
      run.terminal.write(CTRL_C);
      await until(
        AbortSignal.timeout(LIMIT_MS),
        () => !run.alive(),
        () => `the app did not end: ${run.events().join()}`,
      );
      assert.deepEqual(
        got(),
        inputs.map(([, told]) => told),
      );
      assert.ok(run.events().includes("own Ctrl+C"));
      run.terminal.resume();
      await run.until(() => run.output().includes("left:"), "the shell never went on");
      assert.ok(run.output().includes("status:0."), run.output().slice(-300));
      assert.match(run.output(), /line mode:same/u);
    },
  );

  test(
    `an app (${app}) draws all it was told while its terminal was stopped and resized, in one go`,
    { skip },
    async (t) => {
      const run = await startStopped(t, app, undefined, true);
      const before = run.output().length;
      for (const [index, key] of TYPED.split("").entries()) {
        if (index === RESIZED_AT) run.terminal.resize(COLUMNS, ROWS);
        run.terminal.write(key);
        await until(
          AbortSignal.timeout(LIMIT_MS),
          () => run.keys().length > index,
          () => `the app was not told of ${key}: ${run.events().join()}`,
        );
      }
      assert.equal(run.keys(), TYPED);
      run.terminal.resume();
      // What the last keys changed is one piece: none of them had a frame of its own.
      await run.until(() => run.output().includes(`${TYPED.slice(-5)}.`), "the keys never showed");
      const screen = new xterm.Terminal({ cols: COLUMNS, rows: ROWS, allowProposedApi: true });
      t.after(() => screen.dispose());
      await new Promise((resolve) => screen.write(run.output().slice(before), resolve));
      const shown = Array.from({ length: screen.buffer.active.length }, (_row, row) =>
        screen.buffer.active.getLine(row).translateToString(true),
      ).join("");
      const text = `keys:${app === "start" || app === "idle" ? "" : "x".repeat(40)}${TYPED}.`;
      assert.ok(shown.includes(text), shown.slice(-600));
      assert.equal(run.keys(), TYPED);
      run.end("Ctrl+C");
      await run.until(() => run.output().includes("left:"), "the shell never went on");
      assert.ok(run.output().includes("status:0."), run.output().slice(-300));
    },
  );

  test(
    `an app (${app}) that ends itself on SIGTERM does so while its terminal is stopped`,
    { skip },
    async (t) => {
      const run = await startStopped(t, app, undefined, true);
      run.end("SIGTERM");
      await until(
        AbortSignal.timeout(LIMIT_MS),
        () => !run.alive(),
        () => `the app did not end: ${run.events().join()}`,
      );
      run.terminal.resume();
      await run.until(() => run.output().includes("left:"), "the shell never went on");
      assert.ok(run.output().includes("status:0."), run.output().slice(-300));
      assert.match(run.output(), /line mode:same/u);
    },
  );
}

for (const app of ["start", "idle"]) {
  for (const late of ANSWER_DELAYS_MS) {
    test(
      `the shell gets no answer from a terminal (${app}) that reads again while the app closes and answers ${late} ms late`,
      { skip },
      async (t) => {
        const run = await startStopped(t, app, late);
        run.end("SIGTERM");
        // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
        run.terminal.resume();
        await assertGivenBack(run, 143, app);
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
