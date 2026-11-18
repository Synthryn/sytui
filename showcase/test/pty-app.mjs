import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createTerminalModel } from "./terminal-model.mjs";
import { createProbeResponder } from "../../scripts/bench/pty-latency/probes.mjs";
import { loadGuardedNodePty } from "../../packages/sytui/test/pty/node-pty-test-helper.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
// Wide enough for the sidebar beside the page: below 90 columns it folds behind Menu.
export const COLUMNS = 100;
export const ROWS = 32;
const nodePty = await loadGuardedNodePty();

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const skip = nodePty === null ? "node-pty unavailable" : false;

/** The showcase on a pseudo-terminal, with the screen model and a few helpers. */
export function launch(
  env = {},
  responder = null,
  size = { columns: COLUMNS, rows: ROWS },
  observer,
) {
  // The caller's colour switches would turn the app monochrome; a test opts into them through `env`.
  const { NO_COLOR: _noColor, FORCE_COLOR: _forceColor, ...inherited } = process.env;
  const terminal = nodePty.spawn(process.execPath, [join("dist", "main.js")], {
    cols: size.columns,
    rows: size.rows,
    cwd: ROOT,
    env: { ...inherited, TERM: "xterm-256color", ...env },
    name: "xterm-256color",
  });
  const model = createTerminalModel(size.columns, size.rows, observer);
  const session = { terminal, model, output: "" };
  terminal.onData((chunk) => {
    session.output += chunk;
    model.replay(chunk);
    // A terminal that answers capability probes, which is what selects the Kitty route.
    const reply = responder?.feed(chunk) ?? "";
    if (reply !== "") terminal.write(reply);
  });
  const exited = new Promise((resolve) => terminal.onExit(resolve));
  const screen = () => model.snapshot().join("\n");
  const until = async (text) => {
    for (let i = 0; i < 1200; i += 1) {
      if (screen().includes(text)) return;
      await wait(25);
    }
    throw new Error(`never showed ${text}: ${screen()}`);
  };
  /** Output beyond `since` bytes has stopped for `quietMs`: a wait on what the screen model cannot read (Kitty images). */
  const settled = async (since = 0, quietMs = 400, timeoutMs = 20_000) => {
    const started = performance.now();
    let length = -1;
    let changed = started;
    while (performance.now() - started < timeoutMs) {
      const now = performance.now();
      if (session.output.length !== length) {
        length = session.output.length;
        changed = now;
      } else if (length > since && now - changed >= quietMs) return;
      await wait(50);
    }
    throw new Error(`output never settled: ${session.output.slice(-400)}`);
  };
  /** `read()` has returned the same value for `quietMs`: for screens with an animation that keeps the output from going quiet. */
  const stable = async (read, quietMs = 400, timeoutMs = 20_000) => {
    const started = performance.now();
    let value = read();
    let changed = started;
    while (performance.now() - started < timeoutMs) {
      const now = performance.now();
      const next = read();
      if (next !== value) {
        value = next;
        changed = now;
      } else if (now - changed >= quietMs) return;
      await wait(50);
    }
    throw new Error(`value never stabilised: ${screen()}`);
  };
  /** Spaces input: resolves when the app answers with output, or after `maxMs` at the latest. */
  const pace = async (maxMs) => {
    const length = session.output.length;
    const deadline = performance.now() + maxMs;
    while (session.output.length === length && performance.now() < deadline) await wait(1);
  };
  const keys = async (sequence) => {
    for (const key of sequence) {
      terminal.write(key);
      await settled(0, 100);
    }
  };
  /** Click `text` where it is on screen. */
  const click = async (text) => {
    await until(text);
    const rows = model.snapshot();
    const row = rows.findIndex((line) => line.includes(text));
    const column = rows[row].indexOf(text) + 1;
    terminal.write(`\u001b[<0;${column + 1};${row + 1}M\u001b[<0;${column + 1};${row + 1}m`);
  };
  /** Wheel the page down until `text` is on screen, then click it. */
  const scrollAndClick = async (text) => {
    terminal.write("\u001b[<65;60;15M".repeat(300));
    await until(text);
    await settled();
    const rows = model.snapshot();
    const row = rows.findIndex((line) => line.includes(text));
    const column = rows[row].indexOf(text) + 1;
    terminal.write(`\u001b[<0;${column + 1};${row + 1}M\u001b[<0;${column + 1};${row + 1}m`);
  };
  const quit = async () => {
    terminal.write("\u0003");
    return exited;
  };
  return {
    ...session,
    get output() {
      return session.output;
    },
    screen,
    until,
    settled,
    pace,
    stable,
    keys,
    click,
    scrollAndClick,
    quit,
    exited,
  };
}

export const kittyTerminal = () =>
  createProbeResponder({ cols: COLUMNS, rows: ROWS, cellPixelWidth: 9, cellPixelHeight: 19 });
export const KITTY_ENV = { TERM: "xterm-kitty", COLORTERM: "truecolor" };
