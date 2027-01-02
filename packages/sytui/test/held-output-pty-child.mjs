import { spawn, spawnSync } from "node:child_process";
import { error as logError, log } from "node:console";
import { existsSync, writeSync } from "node:fs";
import process from "node:process";
import { createElement, useEffect, useState } from "react";
import { run, useApp, useTerminalProgress, useTerminalTitle } from "@synthryn/sytui";
import { fillTerminal } from "./support/fill-terminal.mjs";

const mode = process.env.SYTUI_TEST_HELD;
/** With this set, the app goes on once the file is there. */
const goFile = process.env.SYTUI_TEST_HELD_GO;

/** More than a terminal takes while nobody reads it. */
function flood(write) {
  for (let line = 0; line < 1000; line += 1) write(`flood-${line}-${"x".repeat(150)}-end`);
}

function Screen() {
  const app = useApp();
  const [broken, setBroken] = useState(false);
  if (broken) throw new Error("stalled-boom");
  const progress = useTerminalProgress();
  const title = useTerminalTitle();
  useEffect(() => {
    // Started again after a kill: report the line mode once the watcher has long had its turn.
    if (mode === "restarted") {
      setTimeout(() => {
        const { stdout } = spawnSync("stty", ["-a"], { stdio: ["inherit", "pipe", "ignore"] });
        writeSync(1, `\u001b]9;sytui-tty:${stdout.toString("base64")}\u0007`);
        app.exit();
      }, 1000);
      return;
    }
    const act = () => {
      if (mode === "flood-exit") {
        flood(log);
        process.exit(7);
      }
      if (mode === "flood-close" || mode === "flood-close-log") {
        flood(mode === "flood-close" ? logError : log);
        process.exitCode = 7;
        app.exit();
        return;
      }
      if (mode.startsWith("stalled")) {
        endStalled(app, setBroken);
        return;
      }
      if (mode === "oom") {
        const kept = [];
        for (;;) kept.push(Array.from({ length: 100_000 }, () => ({})));
      }
      log("held-%s", "log");
      logError("held-%s", "error");
      process.stderr.write(["held", "stderr\n"].join("-"));
      if (mode === "split") {
        // The test ends the app, once it has seen the rows.
        process.once("SIGUSR2", () => app.exit());
        log("held-pid-%d.", process.pid);
        return;
      }
      if (mode === "split-exit") {
        process.stdout.write("held-unfinished");
        process.exit(1);
      }
      if (mode === "survivor") {
        const child = spawn("sleep", ["60"], { detached: true, stdio: "inherit" });
        logError("held-pid-%d.", child.pid);
        process.abort();
      }
      spawnSync("sh", ["-c", "echo held-$((6 * 7))-child >&2"], { stdio: "inherit" });
      if (mode === "marks-kill") return void markAndDie(progress);
      if (mode === "suspend") return suspendAndResume(app);
      if (mode === "abort") process.abort();
      if (mode.endsWith("kill")) process.kill(process.pid, "SIGKILL");
      if (mode === "exit") process.exit(0);
      setTimeout(() => {
        process.stdout.write("");
        app.exit();
      }, 500);
    };
    // Shown while the terminal still reads. Their restores at exit must not wait for it either.
    if (mode.startsWith("stalled") && !mode.includes("linear")) {
      void title("stalled").then(() => progress({ value: 0.5 }));
    }
    if (goFile === undefined) {
      setTimeout(act, 200);
      return;
    }
    const waiting = setInterval(() => {
      if (!existsSync(goFile)) return;
      clearInterval(waiting);
      act();
    }, 20);
  }, [app, progress, title]);
  return createElement("div", { className: "h-full w-full bg-[#101418]" }, "page-up");
}

function endStalled(app, setBroken) {
  if (!mode.includes("linear")) openLink();
  // Nothing more fits, so not one byte of the restore goes out now. Or, as after Ctrl+S, a little
  // is queued that nobody reads.
  if (mode.endsWith("unread")) writeSync(1, "unread-output");
  else fillTerminal(true);
  if (mode.endsWith("exit")) process.exit(7);
  process.exitCode = 7;
  if (mode === "stalled-failure") setBroken(true);
  else app.exit();
}

async function markAndDie(progress) {
  await progress({ value: 0.5 });
  openLink();
  process.kill(process.pid, "SIGKILL");
}

/** As a frame leaves it that is cut inside a link. */
function openLink() {
  writeSync(1, "\u001b]8;;https://example.com\u001b\\");
}

function suspendAndResume(app) {
  app.suspend();
  setTimeout(() => {
    process.stderr.write("held-after-resume\n");
    setTimeout(() => app.exit(), 200);
  }, 500);
}

// Stands in for stopping the process: what it writes now belongs to the shell's screen.
function jobControlStop() {
  process.stderr.write("while-suspended\n");
  setTimeout(() => process.kill(process.pid, "SIGCONT"), 200);
}

const options = {
  split: { advanced: { screenMode: "split-footer", footerHeight: 3 } },
  "split-kill": { advanced: { screenMode: "split-footer", footerHeight: 3 } },
  "split-exit": { advanced: { screenMode: "split-footer", footerHeight: 3 } },
  "linear-kill": { linear: true },
  "stalled-linear-exit": { linear: true },
  "stalled-linear-close": { linear: true },
  "stalled-linear-unread": { linear: true },
  "linear-goes-on": { linear: true },
  "stalled-split-exit": { advanced: { screenMode: "split-footer", footerHeight: 3 } },
  suspend: { advanced: { interrupts: { jobControl: true, jobControlStop } } },
};
const handle = run(createElement(Screen), options[mode] ?? {});
// With nobody waiting for the end, the run says itself why it failed.
if (mode !== "stalled-failure") await handle.waitUntilExit();
if (mode === "linear-goes-on") {
  spawnSync("stty", ["-a"], { stdio: "inherit" });
  log("line-mode-reported");
  // The process goes on until the test has read that.
  setInterval(() => {}, 1000);
}
