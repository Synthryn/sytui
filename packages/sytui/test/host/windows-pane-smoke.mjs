// A `TerminalSurface` with a real program in it, through the built package: what a person does with
// a pane, on the platform it runs on. CI runs it on Windows, where Vitest does not run.
import assert from "node:assert/strict";
import { createElement } from "react";
import { TerminalSurface } from "@synthryn/sytui";
import { render, waitFor } from "@synthryn/sytui/testing";

const PATIENT = { timeout: 20_000 };
const CHILD = `
  const { spawn } = require("node:child_process");
  const readline = require("node:readline");
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const size = () => console.log("SIZE=" + process.stdout.columns + "x" + process.stdout.rows + ".");
  process.stdout.on("resize", size);
  process.on("SIGINT", () => {
    // On Windows Node hears of a new size only while it reads its input in raw mode.
    process.stdin.setRawMode(true);
    console.log("INTERRUPTED");
  });
  console.log("PIDS=" + process.pid + "," + other.pid + ".");
  size();
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    if (line === "quit") { other.kill(); process.exit(3); }
    console.log("GOT=" + line + ".");
  });
`;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const exits = [];
const errors = [];
const pane = (columns, rows) =>
  createElement(TerminalSurface, {
    command: "node",
    args: ["-e", CHILD],
    columns,
    rows,
    onExit: (exit) => exits.push(exit),
    onError: (message) => errors.push(message),
  });

async function open() {
  const view = await render(pane(60, 14), { columns: 80, rows: 24 });
  const shows = (text) =>
    waitFor(() => assert.ok(view.frame().includes(text), view.frame()), PATIENT);
  await shows("SIZE=60x14.");
  const pids = /PIDS=(\d+),(\d+)\./u.exec(view.frame())?.slice(1).map(Number) ?? [];
  assert.equal(pids.length, 2, view.frame());
  assert.ok(pids.every(alive), "both processes run");
  await view.user.press(view.getByRole("region", { name: "terminal" }));
  return { view, shows, pids };
}

const gone = (pids) =>
  waitFor(() => assert.deepEqual(pids.filter(alive), [], "a process outlived its pane"), PATIENT);

const typed = await open();
await typed.view.user.keyboard("typed{Enter}");
await typed.shows("GOT=typed.");
await typed.view.user.keyboard("\u001b[200~pasted text\u001b[201~{Enter}");
await typed.shows("GOT=pasted text.");
await typed.view.user.keyboard("{Ctrl+c}");
await typed.shows("INTERRUPTED");
await typed.view.rerender(pane(50, 12));
await typed.shows("SIZE=50x12.");
await typed.view.user.keyboard("quit{Enter}");
await waitFor(() => assert.deepEqual(exits, [{ code: 3, signal: null }]), PATIENT);
await gone(typed.pids);
await typed.view.unmount();

const closed = await open();
await closed.view.unmount();
await gone(closed.pids);

assert.deepEqual(errors, []);
process.stdout.write("pane with a real program: ok\n");
