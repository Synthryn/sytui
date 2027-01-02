import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { ptySupport, toolSkip } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./held-output-pty-child.mjs", import.meta.url));
const MENU_CHILD = fileURLToPath(new URL("./tmux-menu-pty-child.mjs", import.meta.url));
const ENTER_ALT = "\u001b[?1049h";
const LEAVE_ALT = "\u001b[?1049l";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

async function start(
  t,
  mode,
  nodeOptions = [],
  onStart = () => undefined,
  env = {},
  child = CHILD,
) {
  assert.ok(nodePty, "node-pty is required");
  // Under a shell, as a user runs it: a process that leads the terminal's session takes the
  // terminal with it when it dies, and nothing can be printed afterwards.
  const script = '"$0" "$@"; sleep 1; stty -a; sleep 1';
  const terminal = nodePty.spawn(
    "/bin/sh",
    ["-c", script, process.execPath, ...nodeOptions, child],
    {
      cols: 100,
      rows: 24,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...process.env,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        SYTUI_TEST_HELD: mode,
        ...env,
      },
      name: "xterm-256color",
    },
  );
  onStart(terminal);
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

/** Answers as a terminal whose shell has set colours, a steady cursor and keyboard flags. */
function answerAsThemed(terminal) {
  const answers = [
    ["\u001b]11;?\u001b\\", () => `\u001b]11;${background}\u001b\\`],
    ["\u001b[?u", () => "\u001b[?9u"],
    ["\u001bP$q q\u001b\\", () => "\u001bP1$r2 q\u001b\\"],
    ["\u001b[8$p", () => "\u001b[8;2$y"],
    ["\u001b[c", () => "\u001b[?62;22c"],
    ["\u001b]111\u001b\\", () => ((background = "rgb:0000/0000/0000"), "")],
  ];
  let background = "rgb:2020/3030/5050";
  let pending = "";
  terminal.onData((chunk) => {
    pending += chunk;
    for (;;) {
      const found = answers
        .map(([question, answer]) => ({ at: pending.indexOf(question), question, answer }))
        .filter(({ at }) => at !== -1)
        .toSorted((a, b) => a.at - b.at)[0];
      if (found === undefined) break;
      pending = pending.slice(found.at + found.question.length);
      const answer = found.answer();
      if (answer !== "") terminal.write(answer);
    }
    pending = pending.slice(-16);
  });
}

/** A terminal that names itself Ghostty and has the Kitty keyboard protocol, with no flag set. */
function answerAsGhostty(terminal) {
  let pending = "";
  terminal.onData((chunk) => {
    pending += chunk;
    for (const [question, answer] of [
      ["\u001b[>q", "\u001bP>|ghostty 1.2.0\u001b\\"],
      ["\u001b[?u", "\u001b[?0u"],
      ["\u001b[c", "\u001b[?62;22c"],
    ]) {
      const parts = pending.split(question);
      pending = parts.join("");
      for (let count = 1; count < parts.length; count += 1) terminal.write(answer);
    }
    pending = pending.slice(-16);
  });
}

/**
 * The modes that are not as they were, by number, and the Kitty keyboard flags of the main screen,
 * which had `outerFlags`: each screen has flags of its own.
 */
function leftChanged(output, outerFlags = "0") {
  // Autowrap and the cursor are on in a terminal nobody has changed.
  const modes = new Map();
  const flags = new Map([["main", outerFlags]]);
  let screen = "main";
  for (const [, set, named, to] of output
    .replaceAll("\u001b", "<ESC>")
    .matchAll(/<ESC>\[(?:=(\d+);1u|(\??[\d;]+)([hl]))/g)) {
    if (set !== undefined) {
      flags.set(screen, set);
      continue;
    }
    const numbers = named.replace("?", "").split(";");
    for (const number of numbers) {
      if (["47", "1047", "1049"].includes(number)) screen = to === "h" ? "other" : "main";
      modes.set(`${named.startsWith("?") ? "?" : ""}${number}`, to);
    }
  }
  const changed = [...modes].filter(([mode, to]) => to !== (/^\?(?:7|25)$/.test(mode) ? "h" : "l"));
  return { modes: changed.map(([mode]) => mode), flags: flags.get("main") };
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

// What a shell theme had set is not what the terminal's settings say.
for (const [mode, ending] of [
  ["close", "a normal exit"],
  ["exit", "process.exit()"],
  ["kill", "a kill"],
  ["split-exit", "process.exit() in a split footer"],
  ["split-kill", "a kill in a split footer"],
]) {
  test(
    `the shell's colours, cursor and keyboard flags are back after ${ending}`,
    { skip },
    async (t) => {
      // It ends only once the page is up in its colours, however slow the machine is.
      const directory = mkdtempSync(join(tmpdir(), "sytui-held-output-"));
      t.after(() => rmSync(directory, { recursive: true, force: true }));
      const go = join(directory, "go");
      const run = await start(t, mode, [], answerAsThemed, { SYTUI_TEST_HELD_GO: go });
      await seen(t, run, "page-up");
      await seen(t, run, "\u001b[8h");
      if (!mode.startsWith("split")) await seen(t, run, "\u001b]11;#1014");
      writeFileSync(go, "");
      await until(
        t.signal,
        () => run.exited,
        () => "no exit",
      );
      const last = (pattern) =>
        [...run.output.replaceAll("\u001b", "<ESC>").matchAll(pattern)].at(-1)?.[0];
      if (!mode.startsWith("split")) {
        assert.equal(last(/<ESC>\]11(?:1|;#\w+)/g), "<ESC>]11;#203050");
      } else {
        assert.ok(!run.output.includes("\u001b]111"), "the background was never changed");
      }
      assert.ok(!run.output.includes("\u001b]112"), "the cursor colour was never changed");
      assert.equal(last(/<ESC>\[\d q/g), "<ESC>[2 q");
      assert.equal(last(/<ESC>\[=\d+;1u/g), "<ESC>[=9;1u");
      assert.ok(!run.output.includes("\u001b[<u"), "nothing was pushed");
      assert.deepEqual(leftChanged(run.output, "9"), { modes: [], flags: "9" });
    },
  );
}

test("a killed linear app leaves no mode on and the line mode as it was", { skip }, async (t) => {
  const run = await start(t, "linear-kill");
  await until(
    t.signal,
    () => run.exited,
    () => "no exit",
  );
  assert.ok(run.output.includes("\u001b[?2004h"), "pastes were never told apart");
  assert.deepEqual(leftChanged(run.output), { modes: [], flags: "0" });
  for (const flag of ["icanon", "isig", "echo"]) {
    assert.match(run.output, new RegExp(`(^|\\s)${flag}(\\s|$)`, "m"), `${flag} is off`);
  }
  // Standard error stays where a screen reader follows it.
  assert.ok(run.output.includes("held-stderr"), "standard error was lost");
});

test("a killed app leaves no progress on the tab and no link open", { skip }, async (t) => {
  const run = await start(t, "marks-kill", [], answerAsGhostty, { TERM_PROGRAM: "ghostty" });
  await until(
    t.signal,
    () => run.exited,
    () => "no exit",
  );
  assert.ok(run.output.includes("\u001b]9;4;1;50\u0007"), "no progress was shown");
  const output = run.output.replaceAll("\u001b", "<ESC>").replaceAll("\u0007", "<BEL>");
  assert.equal([...output.matchAll(/<ESC>\]9;4;(\d)/g)].at(-1)[1], "0", "progress stays");
  assert.equal([...output.matchAll(/<ESC>\]8;[^;]*;([^<]*)</g)].at(-1)[1], "", "a link is open");
});

// Ghostty keeps keyboard flags for each screen, and a tall menu is drawn on the other one.
test("an app killed under an open menu leaves both screens' keys alone", { skip }, async (t) => {
  const run = await start(t, "menu", [], answerAsGhostty, { TERM_PROGRAM: "ghostty" }, MENU_CHILD);
  const shownPid = () => /footer of (\d+)/u.exec(run.output)?.[1];
  await until(
    t.signal,
    () => shownPid() !== undefined && run.output.includes("\u001b[=5;1u"),
    () => JSON.stringify(run.output.slice(-600)),
  );
  const pid = Number(shownPid());
  process.kill(pid, "SIGUSR2");
  await seen(t, run, "menu row 8");
  assert.ok(
    run.output.lastIndexOf(ENTER_ALT) > run.output.lastIndexOf(LEAVE_ALT),
    "no menu screen",
  );
  process.kill(pid, "SIGKILL");
  await until(
    t.signal,
    () => run.exited,
    () => "no exit",
  );
  assert.deepEqual(leftChanged(run.output), { modes: [], flags: "0" });
});

// A script that starts the app again shares its process group with it, like the killed one did.
test("a killed app that a script starts again keeps its raw mode", { skip }, async (t) => {
  assert.ok(nodePty, "node-pty is required");
  const script =
    'mode=kill; until SYTUI_TEST_HELD=$mode "$0" "$@"; do mode=restarted; done; echo script-done';
  const terminal = nodePty.spawn("/bin/sh", ["-c", script, process.execPath, CHILD], {
    cols: 100,
    rows: 24,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: { ...process.env, TERM: "xterm-256color" },
    name: "xterm-256color",
  });
  const run = { output: "", exited: false };
  terminal.onData((chunk) => {
    run.output += chunk;
  });
  t.after(() => terminal.kill("SIGKILL"));
  await seen(t, run, "script-done");
  const report = run.output.split("\u001b]9;sytui-tty:")[1];
  const modes = Buffer.from(report.slice(0, report.indexOf("\u0007")), "base64").toString();
  for (const flag of ["-icanon", "-isig", "-echo"]) {
    assert.match(modes, new RegExp(`(^|\\s)${flag}(\\s|$)`, "m"), `${flag} was turned back on`);
  }
});

// An interactive shell's line editor has the terminal once the job is gone, and the watcher must
// leave its line mode alone. zsh keeps the modes the killed app left (`isig` and `opost` off) with
// or without the watcher, so Ctrl-C is checked in bash, which restores them itself.
for (const { shell, args, interrupts } of [
  { shell: "zsh", args: ["-f", "-i"], interrupts: false },
  { shell: "bash", args: ["--norc", "--noprofile", "-i"], interrupts: true },
]) {
  test(
    `the ${shell} prompt after a killed app edits the line`,
    { skip: skip || toolSkip(spawnSync(shell, ["-c", ""]).status === 0, shell) },
    async (t) => {
      assert.ok(nodePty, "node-pty is required");
      const terminal = nodePty.spawn(shell, args, {
        cols: 100,
        rows: 24,
        cwd: fileURLToPath(new URL("../../..", import.meta.url)),
        env: { ...process.env, TERM: "xterm-256color", SYTUI_TEST_HELD: "kill" },
        name: "xterm-256color",
      });
      const run = { output: "", exited: false };
      terminal.onData((chunk) => {
        run.output += chunk;
      });
      terminal.onExit(() => {
        run.exited = true;
      });
      t.after(() => terminal.kill("SIGKILL"));
      // zsh writes bare line feeds while `opost` is off.
      const printed = async (line) =>
        until(
          t.signal,
          () => run.output.replaceAll("\r", "").includes(line),
          () => "never printed: " + JSON.stringify(run.output.slice(-600)),
        );
      const newPrompt = async (keys) => {
        const before = run.output.length;
        terminal.write(keys);
        await until(
          t.signal,
          () => run.output.slice(before).includes("ready> "),
          () => "no prompt: " + JSON.stringify(run.output.slice(-600)),
        );
      };
      // A shell may drop what is typed before it reads the line itself: its own prompt comes first.
      await until(
        t.signal,
        () => run.exited || /[%$#] /.test(run.output),
        () => "the shell shows no prompt: " + JSON.stringify(run.output),
      );
      assert.ok(!run.exited, `${shell} did not start: ${JSON.stringify(run.output)}`);
      // The quotes keep the typed line from matching what the command prints.
      terminal.write("bindkey -e 2>/dev/null; PS1='rea''dy> '\r");
      await seen(t, run, "ready> ");
      terminal.write(`'${process.execPath}' '${CHILD}'\r`);
      // The held bytes are printed after the watcher's look at the line mode, so it has had its turn.
      await seen(t, run, "held-42-child");
      // A new prompt on Enter: the line editor is reading again.
      await newPrompt("\r");
      const prompt = run.output.length;
      terminal.write("echo x''ac\u001b[Db\r");
      await printed("xabc\n");
      // Ctrl-C also drops what was typed after it and not read yet.
      if (interrupts) await newPrompt("echo never''run\u0003");
      terminal.write("echo af''ter\r");
      await printed("after\n");
      const typed = run.output.slice(prompt);
      assert.ok(!typed.includes("^[[D"), `the line mode was changed: ${JSON.stringify(typed)}`);
      assert.ok(!typed.includes("neverrun"), `Ctrl-C did nothing: ${JSON.stringify(typed)}`);
    },
  );
}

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
  await until(
    t.signal,
    () => run.exited,
    () => "no exit",
  );
  for (const text of [...ROWS, "held-unfinished"]) {
    assert.equal(run.output.split(text).length, 2, `${text} was printed again at exit`);
  }
});

// A child that outlives the app keeps its stderr open.
test("a crash gives the terminal back while a child still runs", { skip }, async (t) => {
  const run = await start(t, "survivor");
  await assertPrintedAfterTheScreen(t, run, ["held-error", "held-stderr", "held-pid-"]);
  const pid = await heldPid(t, run);
  assert.ok(process.kill(pid, 0), "the child ended first, so this proves nothing");
  process.kill(pid, "SIGKILL");
});

/**
 * Starts an app that has about 170 kB to print as it ends. The shell writes the app's exit code to a
 * file, which needs no reader of the terminal.
 */
async function startFlood(t, mode, redirect = "") {
  assert.ok(nodePty, "node-pty is required");
  const directory = mkdtempSync(join(tmpdir(), "sytui-held-output-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const files = Object.fromEntries(
    ["go", "code", "errors", "log"].map((name) => [name, join(directory, name)]),
  );
  const terminal = nodePty.spawn(
    "/bin/sh",
    ["-c", `"$0" "$@" ${redirect}; echo $? > "$CODE"`, process.execPath, CHILD],
    {
      cols: 100,
      rows: 24,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...process.env,
        TERM: "xterm-256color",
        SYTUI_TEST_HELD: mode,
        SYTUI_TEST_HELD_GO: files.go,
        SYTUI_LOG: `warn,file=${files.log}`,
        CODE: files.code,
        ERRORS: files.errors,
      },
      name: "xterm-256color",
    },
  );
  const run = { output: "", terminal, files };
  terminal.onData((chunk) => {
    run.output += chunk;
  });
  t.after(() => {
    // A paused terminal never reads its end, and would keep the test file running.
    terminal.resume();
    terminal.kill("SIGKILL");
  });
  await seen(t, run, "page-up");
  return run;
}

async function exitCode(t, run) {
  return until(
    t.signal,
    () => existsSync(run.files.code) && readFileSync(run.files.code, "utf8").trim(),
    () => "the app never ended",
  );
}

const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

for (const [mode, ending] of [
  ["flood-exit", "process.exit()"],
  ["flood-close", "a normal exit with held stderr"],
  ["flood-close-log", "a normal exit with held console.log"],
]) {
  test(`a terminal that stopped reading does not hold up ${ending}`, { skip }, async (t) => {
    const run = await startFlood(t, mode);
    run.terminal.pause();
    writeFileSync(run.files.go, "");
    assert.equal(await exitCode(t, run), "7");
    assert.match(read(run.files.log), /terminal\.held_output_lost/);
  });
}

test(
  "the app says once how much held output a stopped terminal did not get",
  { skip },
  async (t) => {
    // Standard error goes elsewhere, so the notice does not meet the stopped terminal.
    const run = await startFlood(t, "flood-exit", '2> "$ERRORS"');
    run.terminal.pause();
    writeFileSync(run.files.go, "");
    assert.equal(await exitCode(t, run), "7");
    const notices = [
      ...read(run.files.errors).matchAll(/sytui: (\d+) bytes of held output were not printed/g),
    ];
    assert.equal(notices.length, 1, read(run.files.errors));
    const lost = Number(notices[0][1]);
    assert.ok(lost > 0 && lost < 200_000, `lost ${lost} bytes`);
  },
);

for (const [mode, ending] of [
  ["flood-exit", "process.exit()"],
  ["flood-close", "a normal exit with held stderr"],
  ["flood-close-log", "a normal exit with held console.log"],
]) {
  test(`a slow terminal gets all held output at ${ending}`, { skip }, async (t) => {
    const run = await startFlood(t, mode);
    // One piece of output, then the reader is away for a moment: far longer in all than the
    // app waits for a terminal that takes nothing.
    let away = 0;
    run.terminal.onData(() => {
      away += 1;
      run.terminal.pause();
      // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
      void pause(50).then(() => run.terminal.resume());
    });
    writeFileSync(run.files.go, "");
    assert.equal(await exitCode(t, run), "7");
    await seen(t, run, `flood-999-${"x".repeat(150)}-end`);
    // 50 ms away each time: over a second in all.
    assert.ok(away > 20, `the reader was away only ${away} times`);
    for (let line = 0; line < 1000; line += 1) {
      assert.ok(run.output.includes(`flood-${line}-${"x".repeat(150)}-end`), `line ${line}`);
    }
    assert.ok(!read(run.files.log).includes("terminal.held_output_lost"));
  });
}

/**
 * Ends the app on a terminal that has stopped reading, and reads again 2 s later. `after` is what
 * the shell does once the app has ended; it stays, as a user's does.
 */
async function endWhileStalled(t, mode, after) {
  assert.ok(nodePty, "node-pty is required");
  const directory = mkdtempSync(join(tmpdir(), "sytui-held-output-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const go = join(directory, "go");
  const code = join(directory, "code");
  // The shell stays, as a user's does: the terminal is taken from its jobs when it ends.
  const terminal = nodePty.spawn("/bin/sh", ["-c", after, process.execPath, CHILD], {
    cols: 100,
    rows: 24,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      SYTUI_TEST_HELD: mode,
      SYTUI_TEST_HELD_GO: go,
      CODE: code,
      // A terminal that shows progress.
      TERM_PROGRAM: "ghostty",
    },
    name: "xterm-256color",
  });
  answerAsThemed(terminal);
  const run = { output: "" };
  terminal.onData((chunk) => {
    run.output += chunk;
  });
  let ended = false;
  terminal.onExit(() => {
    ended = true;
  });
  t.after(() => {
    terminal.resume();
    if (!ended) terminal.kill("SIGKILL");
  });
  // A linear app draws no page: it has only turned bracketed paste on.
  if (mode.includes("linear")) await seen(t, run, "\u001b[?2004h");
  else {
    await seen(t, run, "page-up");
    await seen(t, run, "\u001b[8h");
    // A split footer draws no background of its own.
    if (!mode.includes("split")) await seen(t, run, "\u001b]11;#1014");
    await seen(t, run, "\u001b]9;4;1;50");
  }
  terminal.pause();
  writeFileSync(go, "");
  await until(
    t.signal,
    () => existsSync(code) && readFileSync(code, "utf8").trim() === "7",
    () => "the app never ended",
  );
  // lint-tests-allow no-real-sleep: how long the reader stays away is what is tested
  await pause(2000);
  terminal.resume();
  return run;
}

// Ctrl+S, the app ends, Ctrl+Q much later: the shell must not sit in the app's screen and modes.
for (const [mode, ending] of [
  ["stalled-exit", "process.exit()"],
  ["stalled-close", "a normal exit"],
  ["stalled-split-exit", "process.exit() in a split footer"],
  ["stalled-failure", "a failed run that says why"],
]) {
  test(`a terminal that reads again after ${ending} is put back as it was`, { skip }, async (t) => {
    const run = await endWhileStalled(t, mode, `"$0" "$@"; echo $? > "$CODE"; exec sleep 600`);
    const last = (pattern) =>
      [...run.output.replaceAll("\u001b", "<ESC>").matchAll(pattern)].at(-1)?.[0];
    const state = () => ({
      ...leftChanged(run.output, "9"),
      background: mode.includes("split") ? null : last(/<ESC>\]11(?:1|;#\w+)/g),
      cursor: last(/<ESC>\[\d q/g),
      progress: last(/<ESC>\]9;4;\d/g),
      link: last(/<ESC>\]8;[^;]*;[^<]*</g),
    });
    const before = {
      modes: [],
      flags: "9",
      background: mode.includes("split") ? null : "<ESC>]11;#203050",
      cursor: "<ESC>[2 q",
      progress: "<ESC>]9;4;0",
      link: "<ESC>]8;;<",
    };
    await until(
      t.signal,
      () => JSON.stringify(state()) === JSON.stringify(before),
      () => `not put back: ${JSON.stringify(state())}`,
    );
  });
}

// The line mode is looked at by the shell, once the app has ended.
const THEN_STTY = `"$0" "$@"; echo $? > "$CODE"; stty -a; exec sleep 600`;
const LINE_MODE = ["icanon", "isig", "echo"].map(
  (flag) => new RegExp(`(^|\\s)${flag}(\\s|$)`, "m"),
);

for (const [mode, ending] of [
  ["stalled-linear-exit", "process.exit()"],
  ["stalled-linear-close", "a normal exit"],
  ["stalled-linear-unread", "a normal exit with a little output unread"],
]) {
  test(`a linear app gives back its modes after ${ending}`, { skip }, async (t) => {
    const run = await endWhileStalled(t, mode, THEN_STTY);
    await until(
      t.signal,
      () =>
        leftChanged(run.output, "9").modes.length === 0 &&
        LINE_MODE.every((flag) => flag.test(run.output)),
      () => `not put back: ${JSON.stringify(run.output.slice(-600))}`,
    );
  });
}

test(
  "a linear app that closes while its process goes on has the line mode back",
  { skip },
  async (t) => {
    const run = await start(t, "linear-goes-on");
    await seen(t, run, "line-mode-reported");
    for (const flag of LINE_MODE) assert.match(run.output, flag);
  },
);

test("a program started since the app ended is not written into", { skip }, async (t) => {
  // With job control the shell gives the next program the terminal.
  const run = await endWhileStalled(
    t,
    "stalled-exit",
    `set -m; "$0" "$@"; echo $? > "$CODE"; sleep 600`,
  );
  // lint-tests-allow no-real-sleep: nothing may arrive, so there is nothing to wait for
  await pause(2000);
  assert.ok(!run.output.includes(LEAVE_ALT), "the restore reached the next program");
});
