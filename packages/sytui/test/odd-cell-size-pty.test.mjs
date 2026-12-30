/**
 * Pictures are uploaded at the size the terminal draws them, whatever the cell size: a terminal
 * that had to scale one would blur it or leave seams.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setImmediate } from "node:timers";
import { fileURLToPath } from "node:url";
import { createProbeResponder } from "../../../scripts/bench/pty-latency/probes.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";

const COLUMNS = 80;
const ROWS = 30;
const ESC = "\u001b";
const MARK = `${ESC}]7777;`;
const GRAPHICS_COMMAND = new RegExp(`${ESC}_G([^;${ESC}]*)[^${ESC}]*${ESC}\\\\`, "gu");
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** Placements of the pictures in `output`, with the pixels each one shows. */
function placements(output) {
  const images = new Map();
  const placed = [];
  for (const [, control] of output.matchAll(GRAPHICS_COMMAND)) {
    const keys = Object.fromEntries(control.split(",").map((pair) => pair.split("=")));
    if (keys.s !== undefined && keys.a !== "q") images.set(keys.i, keys);
    // A virtual placement (U=1) only declares an image and draws nothing.
    if ((keys.a !== "p" && keys.a !== "T") || keys.U === "1") continue;
    const image = images.get(keys.i);
    // The one-pixel pictures of the startup proof are stretched over a cell on purpose.
    if (image === undefined || (image.s === "1" && image.v === "1")) continue;
    placed.push({
      width: Number(keys.w ?? image.s),
      height: Number(keys.h ?? image.v),
      columns: keys.c,
      rows: keys.r,
      offset: keys.X !== undefined || keys.Y !== undefined,
    });
  }
  return placed;
}

async function draw(cellWidth, cellHeight) {
  const directory = createOwnedDirectory("sytui-odd-cells-");
  const gate = join(directory, "graphics");
  // A multiplexer, SSH or a forced renderer would select the cell route.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_RENDERER)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn(
    process.execPath,
    [fileURLToPath(new URL("./odd-cell-size-child.mjs", import.meta.url))],
    {
      cols: COLUMNS,
      rows: ROWS,
      name: "xterm-kitty",
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...env, TERM: "xterm-kitty", COLORTERM: "truecolor", SYTUI_TEST_PHASE_GATE: gate },
    },
  );
  const responder = createProbeResponder({
    cols: COLUMNS,
    rows: ROWS,
    cellPixelWidth: cellWidth,
    cellPixelHeight: cellHeight,
  });
  let output = "";
  let read = 0;
  let written = 0;
  let gated = false;
  try {
    await new Promise((resolve, reject) => {
      terminal.onData((data) => {
        const text = Buffer.from(data).toString("latin1");
        output += text;
        written += text.length;
        const reply = responder.feed(text);
        if (reply) terminal.write(reply);
        // The upload of a frame, not the probe: the app now draws on the graphics route.
        if (!gated && (output.includes("\u001b_Ga=t") || output.includes("\u001b_Ga=T"))) {
          gated = true;
          setImmediate(() => writeFileSync(gate, ""));
        }
        for (
          let start = output.indexOf(MARK, read);
          start >= 0;
          start = output.indexOf(MARK, read)
        ) {
          const end = output.indexOf("\u0007", start);
          if (end < 0) break;
          read = end + 1;
          if (output.slice(start + MARK.length, end) === "done") return resolve();
          // Only the mark itself since the last one: the app is quiet.
          terminal.write(written <= end - start + 1 ? "\u001b[24~" : "\u001b[23~");
          written = 0;
        }
      });
      terminal.onExit(({ exitCode }) =>
        reject(new Error(`child exited ${exitCode}: ${output.slice(-600)}`)),
      );
    });
    return placements(output);
  } finally {
    terminal.kill("SIGKILL");
    removeOwnedDirectory(directory);
  }
}

for (const [width, height] of [
  [7, 15],
  [9, 19],
  [11, 23],
  [13, 29],
  [15, 32],
]) {
  test(`at ${width}x${height} cells no picture is scaled`, { skip }, async () => {
    const placed = await draw(width, height);
    assert.ok(placed.length > 0, "no picture was drawn: the run stayed on the cell route");
    for (const picture of placed) {
      // Without columns and rows the terminal draws the pixels as they are.
      if (picture.columns === undefined && picture.rows === undefined) continue;
      assert.equal(picture.offset, false, "terminals size a scaled picture with an offset apart");
      assert.deepEqual(
        { width: picture.width, height: picture.height },
        { width: Number(picture.columns) * width, height: Number(picture.rows) * height },
      );
    }
  });
}
