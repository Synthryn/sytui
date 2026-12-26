import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createTerminalModel } from "../../../../showcase/test/terminal-model.mjs";
import { until } from "../support/until.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();

const SIZE = { columns: 100, rows: 30 };
const CELL = { width: 10, height: 20 };
const PIXELS_ON = "\u001b[?1016h";
const PIXELS_OFF = "\u001b[?1016l";

/** node-pty sets no pixel size, so the app is started through a shell that does. */
const SET_PIXELS = `
import fcntl, os, struct, sys, termios
size = struct.pack("HHHH", ${SIZE.rows}, ${SIZE.columns}, ${SIZE.columns * CELL.width}, ${SIZE.rows * CELL.height})
fcntl.ioctl(0, termios.TIOCSWINSZ, size)
os.execv(sys.argv[1], sys.argv[1:])
`;

const skip = nodePty === null ? "node-pty unavailable" : process.platform === "win32";

/** Run the app in a terminal that answers for mode 1016 with `state` (0: unknown to it). */
async function start(t, state) {
  const terminal = nodePty.spawn(
    "python3",
    ["-c", SET_PIXELS, process.execPath, join(PTY_ROOT, "pixel-mouse-app.mjs")],
    {
      cols: SIZE.columns,
      rows: SIZE.rows,
      cwd: PTY_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    },
  );
  const model = createTerminalModel(SIZE.columns, SIZE.rows);
  let bytes = "";
  let answered = false;
  terminal.onData((chunk) => {
    bytes += chunk;
    model.replay(chunk);
    if (!answered && bytes.includes("\u001b[?1016$p") && bytes.includes("\u001b[c")) {
      answered = true;
      terminal.write(`\u001bP>|foot(1.20.0)\u001b\\\u001b[?1016;${state}$y\u001b[?62;22c`);
    }
  });
  let exit = null;
  terminal.onExit((result) => {
    exit = result;
  });
  const lines = () => model.snapshot();
  const describe = () => `${lines().join("\n")}\n${JSON.stringify(bytes.slice(-2000))}`;
  const wait = async (done) => {
    const signal = AbortSignal.any([t.signal, AbortSignal.timeout(20_000)]);
    await until(signal, () => done() || exit !== null, describe);
    assert.ok(done(), `the app exited first:\n${describe()}`);
  };
  const shows = (text) => wait(() => lines().join("\n").includes(text));
  const row = (start) => {
    const found = lines().findIndex((line) => line.startsWith(start));
    assert.ok(found >= 0, describe());
    return found;
  };
  return { terminal, wait, shows, row, lines, describe, bytes: () => bytes, exit: () => exit };
}

void test("a pixel-reporting terminal is followed within a cell", { skip }, async (t) => {
  const app = await start(t, 2);
  try {
    await app.wait(() => app.bytes().includes(PIXELS_ON));
    await app.shows("volume 50 values 1");
    const slider = app.row("volume") - 1;
    const area = app.row("volume") + 1;
    const hold = app.row("hold");
    // One-based pixels, as foot reports them; `x` counts from the left edge of the window.
    const report = (code, x, row, end = "M") =>
      app.terminal.write(
        `\u001b[<${code};${x < 0 ? x : x + 1};${row * CELL.height + 11}${end}`,
      );

    // Forty pixels of drag across the track, one report at a time: queued motion is coalesced.
    const shown = () => /volume (\d+) values (\d+)/.exec(app.lines().join("\n"));
    report(0, 80, slider);
    await app.wait(() => shown()?.[1] !== "50");
    for (let x = 84; x <= 120; x += 4) {
      const before = shown()?.[1];
      report(32, x, slider);
      await app.wait(() => shown()?.[1] !== before);
    }
    assert.ok(Number(shown()?.[2]) > 5, app.describe());
    // Off the left edge and released there.
    report(32, -30, slider);
    report(0, -30, slider, "m");
    await app.shows("volume 0 values");

    // Both ends of one cell give different colours.
    const colour = () => /saturation (\d+)/.exec(app.lines().join("\n"))?.[1];
    report(0, 11, area);
    report(0, 11, area, "m");
    await app.wait(() => colour() !== undefined);
    const left = colour();
    report(0, 19, area);
    report(0, 19, area, "m");
    await app.wait(() => colour() !== left);

    report(0, 5, hold);
    await app.shows("held down");
    app.terminal.write("R");
    await app.shows("held cancelled presses 0");
    await app.wait(() => app.bytes().includes(PIXELS_OFF));
    app.terminal.write("T");
    await app.wait(() => app.bytes().lastIndexOf(PIXELS_ON) > app.bytes().indexOf(PIXELS_OFF));
    report(0, 5, hold);
    report(0, 5, hold, "m");
    await app.shows("held up presses 1");

    const before = app.bytes().length;
    app.terminal.write("Q");
    await app.wait(() => app.exit() !== null);
    assert.ok(app.bytes().slice(before).includes(PIXELS_OFF), app.describe());
  } finally {
    if (app.exit() === null) app.terminal.kill();
  }
});

void test("a terminal without mode 1016 reports cells as before", { skip }, async (t) => {
  const app = await start(t, 0);
  try {
    await app.wait(() => app.bytes().includes("\u001b[?1006h"));
    await app.shows("volume 50 values 1");
    const hold = app.row("hold") + 1;
    app.terminal.write(`\u001b[<0;2;${hold}M\u001b[<0;2;${hold}m`);
    await app.shows("held up presses 1");
    app.terminal.write("Q");
    await app.wait(() => app.exit() !== null);
    assert.ok(!app.bytes().includes(PIXELS_ON), app.describe());
  } finally {
    if (app.exit() === null) app.terminal.kill();
  }
});
