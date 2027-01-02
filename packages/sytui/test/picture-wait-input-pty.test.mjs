/**
 * Over SSH a large dialog appears once its pictures are sent. Until then a click is for the page on
 * the screen, however often the mouse has moved before, and Enter presses nothing.
 */
import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createProbeResponder } from "../src/testing-kitty-responder.ts";
import { createVirtualScreen } from "../src/testing-virtual-screen.ts";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./picture-wait-input-pty-child.mjs", import.meta.url));
const SIZE = { cols: 170, rows: 50 };
/** More than the host reads ahead for a frame that does not wait. */
const MOVES = 20;
/** The dialog is there for about half a second at this speed. */
const BYTES_PER_MS = 400;
/** A slow machine may send the last pictures before the mouse has moved often enough. */
const ATTEMPTS = 6;
const MIDDLE = `${SIZE.cols / 2};${SIZE.rows / 2 + 1}`;
const CLICK = `\u001b[<0;${MIDDLE}M\u001b[<0;${MIDDLE}m`;
/** A picture put on the screen. One sent ahead has a placement that shows nothing. */
const SHOWN = /\u001b_Ga=p(?![^;\u001b]*,U=1)/u;
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

function start(t) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    ...SIZE,
    name: "xterm-kitty",
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: {
      ...inherited,
      TERM: "xterm-kitty",
      COLORTERM: "truecolor",
      SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22",
    },
  });
  t.after(() => terminal.kill());
  const responder = createProbeResponder({ ...SIZE, cellPixelWidth: 10, cellPixelHeight: 20 });
  const screen = createVirtualScreen(SIZE.cols, SIZE.rows);
  const link = new Int32Array(new SharedArrayBuffer(4));
  let output = "";
  let changedAt = performance.now();
  let arrived = () => undefined;
  terminal.onData((chunk) => {
    // The link: nothing else arrives while this does.
    Atomics.wait(link, 0, 0, chunk.length / BYTES_PER_MS);
    output += chunk;
    changedAt = performance.now();
    screen.apply(Buffer.from(chunk));
    const answer = responder.feed(chunk);
    if (answer !== "") terminal.write(answer);
    arrived();
  });
  const describe = () => `the terminal was last sent ${JSON.stringify(output.slice(-600))}`;
  return {
    terminal,
    output: () => output,
    until: (condition) => until(t.signal, condition, describe),
    onArrival: (callback) => void (arrived = callback),
    /** The page stands in pictures, and nothing more comes. */
    settled: () =>
      until(
        t.signal,
        () =>
          performance.now() - changedAt >= 400 &&
          SHOWN.test(output) &&
          !screen.snapshot().rows.some((row) => /[a-z]{2}/iu.test(row)),
        describe,
      ),
  };
}

const presses = (output) =>
  Array.from(output.matchAll(/sytui-wait:(page|dialog)/gu), ([, name]) => name);

/**
 * Opens the dialog, moves the mouse and then sends `input`; gives what was pressed until the dialog
 * stands. `null` where the dialog came first.
 */
async function pressWhileWaiting(app, input) {
  const from = app.output().length;
  const since = () => app.output().slice(from);
  let moved = 0;
  let during = null;
  app.onArrival(() => {
    if (during !== null || !since().includes("\u001b_Ga=t")) return;
    if (SHOWN.test(since())) during = false;
    else if (moved < MOVES) app.terminal.write(`\u001b[<35;${30 + (moved += 1)};3M`);
    else {
      during = true;
      app.terminal.write(input);
    }
  });
  app.terminal.write("\r");
  await app.until(() => during !== null);
  await app.settled();
  return during ? presses(since()) : null;
}

for (const [name, input, pressed] of [
  ["a click while a dialog waits for its pictures is for the page", CLICK, ["page", "page"]],
  ["Enter while a dialog waits for its pictures presses nothing", "\r", ["page"]],
  ["Space while a dialog waits for its pictures presses nothing", " ", ["page"]],
])
  test(name, { skip }, async (t) => {
    const app = start(t);
    await app.settled();
    let result = null;
    for (let attempt = 0; result === null && attempt < ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        app.terminal.write("\u001b[27u");
        await app.settled();
      }
      result = await pressWhileWaiting(app, input);
    }
    assert.ok(result !== null, "the dialog never waited long enough for its pictures");
    assert.deepEqual(result, pressed);

    // The same input is for the dialog once that is on the screen.
    const shown = app.output().length;
    app.terminal.write(input);
    await app.until(() => presses(app.output().slice(shown)).length > 0);
    assert.deepEqual(presses(app.output().slice(shown)), ["dialog"]);
  });
