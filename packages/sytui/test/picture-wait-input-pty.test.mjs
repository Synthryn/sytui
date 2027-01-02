/**
 * Over SSH a large dialog appears once its pictures are sent. Until then a click is for the page on
 * the screen, however often the mouse has moved before, and Enter presses nothing.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const MOVES = 20;
/** F5, which the page reports: what was sent before it has been handled then. */
const READ = "\u001b[15~";
const MIDDLE = `${SIZE.cols / 2};${SIZE.rows / 2 + 1}`;
const CLICK = `\u001b[<0;${MIDDLE}M\u001b[<0;${MIDDLE}m`;
/** Whether a picture was put on the screen. One sent ahead has a placement that shows nothing. */
const showsPicture = (output) =>
  output
    .split("\u001b_Ga=p")
    .slice(1)
    .some((rest) => rest.includes("\u001b") && !rest.split("\u001b", 1)[0].includes(",U=1"));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

function start(t) {
  const folder = mkdtempSync(join(tmpdir(), "sytui-wait-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const log = join(folder, "presses");
  writeFileSync(log, "");
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn(process.execPath, [CHILD, log], {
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
  let output = "";
  let held = Promise.withResolvers();
  let holdsAt = null;
  let changedAt = performance.now();
  terminal.onData((chunk) => {
    output += chunk;
    changedAt = performance.now();
    screen.apply(Buffer.from(chunk));
    const answer = responder.feed(chunk);
    if (answer !== "") terminal.write(answer);
    if (holdsAt === null || !output.slice(holdsAt).includes("\u001b_Ga=t")) return;
    holdsAt = null;
    terminal.pause();
    held.resolve();
  });
  const describe = () => `the terminal was last sent ${JSON.stringify(output.slice(-600))}`;
  return {
    terminal,
    output: () => output,
    until: (condition) => until(t.signal, condition, describe),
    presses: () => readFileSync(log, "utf8").split("\n").slice(0, -1),
    /** Takes nothing more from the next picture on, until `resume`. */
    held: () => {
      held = Promise.withResolvers();
      holdsAt = output.length;
      return held.promise;
    },
    /** The page stands in pictures, and nothing more comes. */
    settled: () =>
      until(
        t.signal,
        () =>
          performance.now() - changedAt >= 400 &&
          showsPicture(output) &&
          !screen.snapshot().rows.some((row) => /[a-z]{2}/iu.test(row)),
        describe,
      ),
  };
}

for (const { name, input, pressed } of [
  {
    name: "a click while a dialog waits for its pictures is for the page",
    input: CLICK,
    pressed: ["page", "page", "read"],
  },
  {
    name: "Enter while a dialog waits for its pictures presses nothing",
    input: "\r",
    pressed: ["page", "read"],
  },
  {
    name: "Space while a dialog waits for its pictures presses nothing",
    input: " ",
    pressed: ["page", "read"],
  },
])
  test(name, { skip }, async (t) => {
    const app = start(t);
    await app.settled();
    const from = app.output().length;
    const isShown = () => showsPicture(app.output().slice(from));
    const held = app.held();
    app.terminal.write("\r");
    await held;
    assert.ok(!isShown(), "the dialog did not wait for its pictures");
    for (let moved = 1; moved <= MOVES; moved += 1)
      app.terminal.write(`\u001b[<35;${30 + moved};3M`);
    app.terminal.write(`${input}${READ}`);
    await app.until(() => app.presses().includes("read"));
    app.terminal.resume();
    await app.until(isShown);
    await app.settled();
    assert.deepEqual(app.presses(), pressed);

    // The same input is for the dialog once that is on the screen.
    app.terminal.write(input);
    await app.until(() => app.presses().length > pressed.length);
    assert.deepEqual(app.presses(), [...pressed, "dialog"]);
  });
