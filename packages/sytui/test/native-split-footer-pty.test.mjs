import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import xterm from "@xterm/headless";

import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./native-split-footer-pty-child.mjs", import.meta.url));
const MENU_CHILD = fileURLToPath(new URL("./tmux-menu-pty-child.mjs", import.meta.url));
const COLUMNS = 60;
const ROWS = 10;
/** Ends a hung case. A machine under load can take many seconds to start the app. */
const HANG_MS = 60_000;
/** How long the reader stays away. */
const STALL_MS = 1500;
const SHELL = Array.from({ length: 14 }, (_, line) => `shell line ${line + 1}`);
// A shell that prints its lines, runs the app, and after a stop prints a line and continues it.
const SCRIPT = `for i in $(seq 1 ${SHELL.length}); do echo "shell line $i"; done
"$0" "$@"
while [ -n "$(jobs -s)" ]; do echo STOPPED; read -r _; fg >/dev/null; done
echo AFTER
`;

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** A terminal's scrollback and screen, without the blank lines at the end. */
function createScreen(rows) {
  const terminal = new xterm.Terminal({
    cols: COLUMNS,
    rows,
    scrollback: 5000,
    allowProposedApi: true,
  });
  return {
    write: (chunk) => terminal.write(chunk),
    resize: (columns, newRows) => terminal.resize(columns, newRows),
    wraps: () => terminal.modes.wraparoundMode,
    lines() {
      const buffer = terminal.buffer.active;
      const lines = Array.from({ length: buffer.length }, (_, row) =>
        buffer.getLine(row).translateToString(true).trimEnd(),
      );
      while (lines.at(-1) === "") lines.pop();
      return lines;
    },
  };
}

/** Run the app under a shell and hand its screen to `drive`. */
async function inShell(t, environment, drive, rows = ROWS) {
  assert.ok(nodePty, "node-pty is required");
  const terminal = nodePty.spawn(
    "bash",
    ["--norc", "--noprofile", "-i", "-c", `exec 2>&1; ${SCRIPT}`, process.execPath, CHILD],
    {
      cols: COLUMNS,
      rows,
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, ...environment, TERM: "xterm-256color" },
      name: "xterm-256color",
    },
  );
  const screen = createScreen(rows);
  let exited = false;
  let output = "";
  terminal.onExit(() => {
    exited = true;
  });
  terminal.onData((chunk) => {
    output += chunk;
    screen.write(chunk);
    // The question a release ends with.
    if (chunk.includes("\u001b[5n")) terminal.write("\u001b[0n\u001b[?62;22c\u001b[0n");
  });
  t.after(() => {
    if (!exited) terminal.kill("SIGKILL");
  });
  const shows = (text) =>
    until(
      t.signal,
      () => screen.lines().some((line) => line.includes(text)),
      () => screen.lines().join("\n"),
    );
  const last = Number(environment.FOOTER_ROWS) - 1;
  await shows(`footer ${last || "0 pid"}`);
  const pid = Number(/pid (\d+)/.exec(screen.lines().findLast((line) => line.includes("pid ")))[1]);
  await drive({ terminal, screen, shows, pid, output: () => output });
}

/** Lines of the shell and the app's finished rows, each once and in order. */
function assertKept(lines) {
  const written = lines.filter((line) => /^(shell line|item) /.test(line));
  assert.deepEqual(written, [...SHELL, "item one", "item two"], lines.join("\n"));
}

/** What the shell printed next starts the row under the kept footer, or where an erased one was. */
function assertFollows(lines, next, { footerRows, exitFooter }) {
  const at = lines.findIndex((line) => line.startsWith(next));
  // A job-control shell announces a stop itself, under a blank row.
  const before = lines.slice(0, at).findLast((line) => line !== "" && !line.startsWith("[1]"));
  const expected =
    exitFooter === "clear"
      ? "item two"
      : footerRows === 1
        ? "footer 0"
        : `footer ${footerRows - 1}`;
  assert.ok(before?.startsWith(expected), `${next} is not under ${expected}:\n${lines.join("\n")}`);
}

const CASES = ["bottom", "cursor"].flatMap((anchor) =>
  [3, ROWS].flatMap((footerRows) =>
    ["keep", "clear"].map((exitFooter) => ({ anchor, footerRows, exitFooter })),
  ),
);

for (const ending of ["exit", "error", "process-exit"]) {
  // More rows than one batch holds.
  for (const count of [1, 150]) {
    void test(
      `${count} rows added right before the app ends (${ending}) are all printed`,
      // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
      { skip, timeout: HANG_MS },
      async (t) => {
        const environment = { FOOTER_ROWS: "3", ENDING: ending, LATE: String(count) };
        await inShell(t, environment, async ({ screen, shows, pid }) => {
          process.kill(pid, "SIGUSR2");
          await shows("AFTER");
          assert.deepEqual(
            screen.lines().filter((line) => line.startsWith("late ")),
            Array.from({ length: count }, (_, row) => `late ${row}`),
          );
        });
      },
    );
  }
}

for (const settings of CASES) {
  const { anchor, footerRows, exitFooter } = settings;
  const environment = { ANCHOR: anchor, FOOTER_ROWS: String(footerRows), EXIT_FOOTER: exitFooter };
  const name = `anchor ${anchor}, ${footerRows} footer rows, ${exitFooter}`;

  // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
  void test(`${name}: the shell goes on below an exit`, { skip, timeout: HANG_MS }, async (t) => {
    await inShell(t, { ...environment, ENDING: "exit" }, async ({ screen, shows, pid }) => {
      process.kill(pid, "SIGUSR2");
      await shows("AFTER");
      assertKept(screen.lines());
      assertFollows(screen.lines(), "AFTER", settings);
    });
  });

  void test(
    `${name}: the shell goes on below a failed app`,
    // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
    { skip, timeout: HANG_MS },
    async (t) => {
      await inShell(t, { ...environment, ENDING: "error" }, async ({ screen, shows, pid }) => {
        process.kill(pid, "SIGUSR2");
        await shows("AFTER");
        assertKept(screen.lines());
        // The error is printed first.
        const lines = screen.lines();
        const report = lines.findIndex((line) => line.includes("app failed"));
        const first = lines.findLastIndex(
          (line, index) => index < report && /^(footer|item) /.test(line),
        );
        assertFollows(lines, lines[first + 1], settings);
      });
    },
  );

  void test(
    `${name}: the shell goes on below a signalled app`,
    // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
    { skip, timeout: HANG_MS },
    async (t) => {
      await inShell(t, { ...environment, ENDING: "exit" }, async ({ screen, shows, pid }) => {
        process.kill(pid, "SIGTERM");
        await shows("AFTER");
        assertKept(screen.lines());
        // The shell says first how the app ended.
        assertFollows(screen.lines(), "Terminated", settings);
      });
    },
  );

  void test(
    `${name}: the shell goes on below a suspended app`,
    // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
    { skip, timeout: HANG_MS },
    async (t) => {
      await inShell(t, { ...environment, ENDING: "suspend" }, async (app) => {
        // The rows are written after the first footer; a stop in between leaves them for later.
        await app.shows("item two");
        process.kill(app.pid, "SIGUSR2");
        await app.shows("STOPPED");
        assertKept(app.screen.lines());
        // A suspended footer stays, whatever exit does with it.
        assertFollows(app.screen.lines(), "STOPPED", { footerRows, exitFooter: "keep" });
        app.terminal.write("\r");
        await until(
          t.signal,
          () => {
            const lines = app.screen.lines();
            return (
              lines.findLastIndex((line) => line.startsWith("footer")) > lines.indexOf("STOPPED")
            );
          },
          () => app.screen.lines().join("\n"),
        );
        const resumed = app.screen.lines().findLastIndex((line) => line.startsWith("footer 0"));
        process.kill(app.pid, "SIGUSR2");
        await app.shows("AFTER");
        const lines = app.screen.lines();
        assertKept(lines);
        // Under the kept footer, or on the row where the erased one began.
        assert.equal(
          lines.findIndex((line) => line.startsWith("AFTER")),
          exitFooter === "clear" ? resumed : resumed + footerRows,
          lines.join("\n"),
        );
      });
    },
  );
}

for (const anchor of ["bottom", "cursor"]) {
  void test(
    `anchor ${anchor}: a row printed as the app ends leaves the kept footer whole`,
    // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
    { skip, timeout: HANG_MS },
    async (t) => {
      const environment = {
        ANCHOR: anchor,
        FOOTER_ROWS: String(ROWS),
        EXIT_FOOTER: "keep",
        ENDING: "log",
      };
      await inShell(t, environment, async ({ screen, shows, pid }) => {
        process.kill(pid, "SIGUSR2");
        await shows("AFTER");
        const lines = screen.lines();
        const after = lines.findIndex((line) => line.startsWith("AFTER"));
        assert.deepEqual(
          lines.slice(after - ROWS, after).map((line) => line.split(" pid ")[0]),
          Array.from({ length: ROWS }, (_, row) => `footer ${row}`),
          lines.join("\n"),
        );
        assert.ok(lines.includes("late row"), lines.join("\n"));
      });
    },
  );
}

async function stallAndSignal({ terminal, screen, shows, pid }) {
  terminal.pause();
  // lint-tests-allow no-real-sleep: the app has to run into a terminal that is not reading
  await sleep(STALL_MS);
  process.kill(pid, "SIGTERM");
  // lint-tests-allow no-real-sleep: the app closes while the frame is still cut
  await sleep(STALL_MS);
  terminal.resume();
  await shows("AFTER");
  assert.equal(screen.wraps(), true, "the shell is left without autowrap");
}

// A frame of thirty changing rows is longer than the terminal's buffer, so one is cut while the
// reader is away.
void test(
  "a signal that cuts a frame leaves autowrap on",
  // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
  { skip, timeout: HANG_MS },
  async (t) => {
    const environment = {
      ANCHOR: "bottom",
      FOOTER_ROWS: "30",
      EXIT_FOOTER: "keep",
      ENDING: "exit",
      REPAINT: "1",
    };
    await inShell(t, environment, stallAndSignal, 40);
  },
);

void test(
  "a burst of console lines is printed whole and in order while the app runs",
  // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
  { skip, timeout: HANG_MS },
  async (t) => {
    await inShell(t, { FOOTER_ROWS: "3", BURST: "2000" }, async ({ screen, shows, pid }) => {
      process.kill(pid, "SIGUSR2");
      await shows("burst 1999");
      const lines = screen.lines();
      assert.deepEqual(
        lines.filter((line) => line.startsWith("burst ")),
        Array.from({ length: 2000 }, (_, line) => `burst ${line}`),
      );
      // Above the footer, which is still the app's.
      assert.ok(
        lines.lastIndexOf("burst 1999") < lines.findLastIndex((line) => line === "footer 2"),
      );
    });
  },
);

void test(
  "a prompt mark asks for no redraw, and an exit code no terminal reads stops no later row",
  // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
  { skip, timeout: HANG_MS },
  async (t) => {
    await inShell(t, { FOOTER_ROWS: "3", MARKS: "1" }, async ({ screen, shows, output }) => {
      await shows("item five");
      assert.deepEqual(
        screen.lines().filter((line) => line.startsWith("item ")),
        ["item one", "item two", "item three", "item four", "item five"],
      );
      assert.deepEqual(
        output()
          .split("\u001b]133;")
          .slice(1)
          .map((rest) => rest.slice(0, rest.indexOf("\u001b"))),
        ["A;redraw=0", "D", "D", "D", "D;0"],
      );
    });
  },
);

void test(
  "after a resize an auto footer is given the terminal's rows again",
  // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
  { skip, timeout: HANG_MS },
  async (t) => {
    const environment = { FOOTER_ROWS: "3", SHOW_ROWS: "1" };
    await inShell(t, environment, async ({ terminal, screen, shows }) => {
      await shows(`rows=${ROWS}`);
      for (const rows of [24, 16, 20]) {
        screen.resize(COLUMNS, rows);
        terminal.resize(COLUMNS, rows);
        await shows(`footer 2 rows=${rows}`);
      }
    });
  },
);

void test(
  "a click finds the footer's button in a Kitty that got taller",
  // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
  { skip, timeout: HANG_MS },
  async (t) => {
    const taller = 2 * ROWS;
    const environment = { FOOTER_ROWS: "2", BUTTON: "1", BURST: "1", TERM_PROGRAM: "" };
    const app = nodePty.spawn(
      "bash",
      ["--norc", "--noprofile", "-c", SCRIPT, process.execPath, CHILD],
      {
        cols: COLUMNS,
        rows: ROWS,
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { ...process.env, ...environment, TERM: "xterm-kitty" },
        name: "xterm-kitty",
      },
    );
    t.after(() => app.kill("SIGKILL"));
    // Without a scrollback to take lines from, it adds blank rows at the foot as Kitty does.
    const kitty = new xterm.Terminal({
      cols: COLUMNS,
      rows: ROWS,
      scrollback: 0,
      allowProposedApi: true,
      // Kitty tells its size in cells when asked.
      windowOptions: { getWinSizeChars: true },
    });
    // Its secondary attributes stay those of xterm.js, in which no backspace leads to the row before as in Kitty
    // from 0.43 on. So it gets what every Kitty understands.
    kitty.parser.registerCsiHandler({ prefix: ">", final: "q" }, () => {
      app.write("\u001bP>|kitty(0.51.1)\u001b\\");
      return true;
    });
    let rowsTold = 0;
    kitty.onData((answer) => {
      if (answer.startsWith("\u001b[") && answer.endsWith("R")) rowsTold += 1;
      app.write(answer);
    });
    app.onData((chunk) => kitty.write(chunk));
    const lines = () =>
      Array.from({ length: kitty.rows }, (_, row) =>
        kitty.buffer.active.getLine(row).translateToString(true).trimEnd(),
      );
    const rowOf = (text) => lines().findIndex((line) => line.startsWith(text));
    const shows = (text) =>
      until(
        t.signal,
        () => rowOf(text) >= 0,
        () => lines().join("\n"),
      );
    const click = async (clicks) => {
      const at = `1;${rowOf("clicks ") + 1}`;
      app.write(`\u001b[<0;${at}M\u001b[<0;${at}m`);
      await shows(`clicks ${clicks}`);
    };
    await shows("clicks 0");
    await click(1);
    const resized = new Promise((resolve) => kitty.onResize(resolve));
    kitty.resize(COLUMNS, taller);
    await resized;
    const toldBefore = rowsTold;
    app.resize(COLUMNS, taller);
    // The app takes clicks again once it has read where its footer stands, and it reads that answer first.
    await until(
      t.signal,
      () => rowsTold > toldBefore,
      () => lines().join("\n"),
    );
    await click(2);
    assert.ok(rowOf("clicks ") < taller - 1, `above the foot: ${lines().join("\n")}`);
    process.kill(Number(/pid (\d+)/.exec(lines()[rowOf("footer 0 pid")])[1]), "SIGUSR2");
    await shows("burst 0");
    await click(3);
    assert.ok(rowOf("clicks ") < taller - 1, `above the foot: ${lines().join("\n")}`);
  },
);

const linesOf = (buffer) =>
  Array.from({ length: buffer.length }, (_, row) =>
    buffer.getLine(row).translateToString(true).trimEnd(),
  );

void test(
  "Ctrl+Z and fg under an open menu in Ghostty keep what was printed there and bring the menu back",
  // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
  { skip, timeout: HANG_MS },
  async (t) => {
    const directory = createOwnedDirectory("sytui-menu-suspend-");
    const printed = join(directory, "printed");
    const size = { cols: COLUMNS, rows: 24 };
    const app = nodePty.spawn(
      "bash",
      ["--norc", "--noprofile", "-i", "-c", `exec 2>&1; ${SCRIPT}`, process.execPath, MENU_CHILD],
      {
        ...size,
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { ...process.env, TERM: "xterm-ghostty", TERM_PROGRAM: "", PRINTED: printed },
        name: "xterm-ghostty",
      },
    );
    t.after(() => {
      app.kill("SIGKILL");
      removeOwnedDirectory(directory);
    });
    const ghostty = new xterm.Terminal({ ...size, scrollback: 5000, allowProposedApi: true });
    ghostty.parser.registerCsiHandler({ prefix: ">", final: "q" }, () => {
      app.write("\u001bP>|ghostty 1.3.1\u001b\\");
      return true;
    });
    ghostty.onData((answer) => app.write(answer));
    app.onData((chunk) => ghostty.write(chunk));
    const shown = () => linesOf(ghostty.buffer.active);
    const all = () => linesOf(ghostty.buffer.normal);
    const reaches = (condition) => until(t.signal, condition, () => shown().join("\n"));
    const foot = () => shown().findLast((line) => line.startsWith("footer of "));

    await reaches(() => foot() !== undefined);
    const pid = Number(foot().slice("footer of ".length));
    process.kill(pid, "SIGUSR2");
    await reaches(() => shown().includes("menu row 8"));
    assert.equal(ghostty.buffer.active.type, "alternate", "the menu has a screen of its own");
    process.kill(pid, "SIGUSR2");
    await reaches(() => existsSync(printed));
    app.write("\u001a");
    await reaches(() => shown().includes("STOPPED"));
    assert.equal(ghostty.buffer.active.type, "normal", "the shell has its screen back");
    assert.ok(all().indexOf("first printed line") > 0, all().join("\n"));
    assert.ok(all().indexOf("first printed line") < all().indexOf("STOPPED"), all().join("\n"));

    app.write("\r");
    await reaches(() => shown().lastIndexOf("menu row 8") > shown().indexOf("STOPPED"));
    process.kill(pid, "SIGUSR2");
    await reaches(() => shown().includes("second printed line"));
    process.kill(pid, "SIGUSR2");
    await reaches(() => shown().lastIndexOf("menu row 8") < all().indexOf("STOPPED"));
    process.kill(pid, "SIGTERM");
    await reaches(() => shown().includes("AFTER"));
    const printedLines = all().filter((line) => /^(shell|first|second) /.test(line));
    assert.deepEqual(
      printedLines,
      [...SHELL, "first printed line", "second printed line"],
      all().join("\n"),
    );
  },
);
