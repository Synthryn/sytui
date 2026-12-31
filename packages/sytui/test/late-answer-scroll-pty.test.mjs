/**
 * A terminal over a slow connection tells its graphics and its cell size after the app has drawn.
 * No scrolled box may show another place then, not for one frame.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setImmediate } from "node:timers";
import { fileURLToPath } from "node:url";
import { createProbeResponder } from "../src/testing-kitty-responder.ts";
import { createVirtualScreen } from "../src/testing-virtual-screen.ts";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";

const COLUMNS = 100;
const ROWS = 12;
/** A mark of the child, or the end of a frame the terminal shows at once. */
const STOP = new RegExp(String.raw`\u001b\]7777;([^\u0007]*)\u0007|\u001b\[\?2026l`, "gu");
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** What the boxes show before the terminal answers, in every frame after it, and the child's verdict. */
async function drawWithLateAnswers(items, target) {
  const directory = createOwnedDirectory("sytui-late-answer-");
  const gate = join(directory, "graphics");
  // A multiplexer, SSH or a forced renderer would select the cell route.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_RENDERER)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn(
    process.execPath,
    [fileURLToPath(new URL("./late-answer-scroll-pty-child.mjs", import.meta.url))],
    {
      cols: COLUMNS,
      rows: ROWS,
      name: "xterm-kitty",
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...env,
        TERM: "xterm-kitty",
        COLORTERM: "truecolor",
        SYTUI_TEST_PHASE_GATE: gate,
        SYTUI_TEST_ITEMS: String(items),
        SYTUI_TEST_TARGET: String(target),
      },
    },
  );
  const responder = createProbeResponder({
    cols: COLUMNS,
    rows: ROWS,
    cellPixelWidth: 10,
    cellPixelHeight: 22,
  });
  const screen = createVirtualScreen(COLUMNS, ROWS);
  const shown = () => screen.snapshot().rows.map((row) => row.match(/[a-z]+ \d+\.\d+/gu) ?? []);
  const frames = [];
  let before = null;
  let held = "";
  let pending = "";
  let written = 0;
  let gated = false;
  try {
    return await new Promise((resolve, reject) => {
      terminal.onData((data) => {
        const text = Buffer.from(data).toString("latin1");
        const reply = responder.feed(text);
        if (before === null) held += reply;
        else if (reply) terminal.write(reply);
        // The upload of a frame, not the probe: the app now draws on the graphics route.
        const uploads = text.includes("\u001b_Ga=t") || text.includes("\u001b_Ga=T");
        if (before !== null && !gated && uploads) {
          gated = true;
          setImmediate(() => writeFileSync(gate, ""));
        }
        pending += text;
        let read = 0;
        for (const stop of pending.matchAll(STOP)) {
          const bytes = pending.slice(read, stop.index);
          screen.apply(Buffer.from(bytes, "latin1"));
          written += bytes.length;
          read = stop.index + stop[0].length;
          const [, type] = stop;
          if (type === undefined) {
            if (before !== null) frames.push(shown());
          } else if (type === "sync") {
            terminal.write(written === 0 ? "\u001b[24~" : "\u001b[23~");
            written = 0;
          } else if (type === "drawn") {
            before = shown();
            terminal.write(held);
          } else {
            frames.push(shown());
            resolve({ before, frames, verdict: type });
          }
        }
        pending = pending.slice(read);
      });
      terminal.onExit(({ exitCode }) =>
        reject(new Error(`child exited ${exitCode}: ${pending.slice(-600)}`)),
      );
    });
  } finally {
    terminal.kill("SIGKILL");
    removeOwnedDirectory(directory);
  }
}

const LISTS = [
  {
    name: "of 30 items, one row each",
    items: 30,
    target: 10,
    stand: { tail: "tail 29.3", read: "read 9.0", plain: "plain 6.0", reversed: "reversed 0.3" },
  },
  {
    // A feed mounts a part of these, measures it, and lets go of what is far away.
    name: "of 500 items, one to five rows each",
    items: 500,
    target: 250,
    stand: { tail: "tail 499.6", read: "read 493.0", plain: "plain 2.2", reversed: "reversed 0.3" },
  },
];

for (const { name, items, target, stand } of LISTS)
  test(`a late answer of the terminal moves no scrolled box: lists ${name}`, { skip }, async () => {
    const { before, frames, verdict } = await drawWithLateAnswers(items, target);
    const column = (box) => before.flat().filter((text) => text.startsWith(`${box} `));
    // Every box stands where only the layout can have put it.
    assert.deepEqual(
      {
        tail: column("tail").at(-1),
        read: column("read")[0],
        plain: column("plain")[0],
        reversed: column("reversed").at(-1),
      },
      stand,
    );
    assert.equal(column("middle")[0], `middle ${target}.0`);
    assert.ok(frames.length > 1, "the app drew nothing after the answers");
    for (const frame of frames) assert.deepEqual(frame, before);
    assert.equal(verdict, "done:true");
  });
