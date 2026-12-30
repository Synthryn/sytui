import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import xterm from "@xterm/headless";

import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./native-split-footer-pty-child.mjs", import.meta.url));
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
  const terminal = new xterm.Terminal({ cols: COLUMNS, rows, allowProposedApi: true });
  return {
    write: (chunk) => terminal.write(chunk),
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
  terminal.onExit(() => {
    exited = true;
  });
  terminal.onData((chunk) => {
    screen.write(chunk);
    // The question a release ends with.
    if (chunk.includes("\u001b[5n")) terminal.write("\u001b[0n");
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
  await drive({ terminal, screen, shows, pid });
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

const SLOW_ROWS = 40_000;

/** Let the terminal read a little at a time; it needs far longer than an exit may take. */
function readSlowly(t, terminal) {
  terminal.pause();
  const timer = setInterval(() => {
    terminal.resume();
    setImmediate(() => terminal.pause());
  }, 40);
  t.after(() => clearInterval(timer));
}

for (const [ending, exitFooter] of [
  ["exit", "clear"],
  ["exit", "keep"],
  ["print", "clear"],
]) {
  void test(
    `an app ends in time on a slow terminal and restores it (${ending}, ${exitFooter})`,
    // lint-tests-allow no-timeout-override: drives a real shell and app in a PTY, which a loaded machine starts slowly
    { skip, timeout: HANG_MS },
    async (t) => {
      const environment = {
        FOOTER_ROWS: "3",
        EXIT_FOOTER: exitFooter,
        ENDING: ending,
        LATE: String(SLOW_ROWS),
      };
      await inShell(t, environment, async ({ terminal, pid }) => {
        let output = "";
        terminal.onData((chunk) => {
          output += chunk;
        });
        const seen = (text) =>
          until(
            t.signal,
            () => output.includes(text),
            () => JSON.stringify(output.slice(-400)),
          );
        readSlowly(t, terminal);
        process.kill(pid, "SIGUSR2");
        await seen("late 1");
        // Ends the app that only prints, and must not hold up one that is closing.
        process.kill(pid, "SIGTERM");
        await seen("AFTER");
        assert.ok(!output.includes(`late ${SLOW_ROWS - 1}`), "the exit waited for the whole print");
        for (const mode of ["?2004l", "?1004l", "?25h"]) {
          assert.ok(output.includes(`\u001b[${mode}`), `${mode} is missing`);
        }
      });
    },
  );
}
