/**
 * With `layout: "pixels"` flex and grid boxes stand where Chrome puts them, to the pixel. The
 * stored boxes are what Chrome 159 drew with Tailwind 4.3.5 on an 8 x 16 px cell.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createProbeResponder } from "../src/testing-kitty-responder.ts";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";

const CELL = { width: 8, height: 16 };
const SIZE = { cols: 120, rows: 44 };
/** Chrome keeps fractions of a pixel; SyTUI draws and reports the nearest whole one. */
const ROUNDING = 0.5;

const stored = (name) =>
  JSON.parse(readFileSync(new URL(`./chrome/data/${name}.json`, import.meta.url), "utf8"));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** Each case's boxes as the app laid them out, by node. */
async function measured() {
  const directory = createOwnedDirectory("sytui-pixel-boxes-");
  const gate = join(directory, "graphics");
  const boxes = join(directory, "boxes.json");
  // A multiplexer, SSH or a forced renderer would select the cell route.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_RENDERER)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn(
    process.execPath,
    [fileURLToPath(new URL("./chrome-pixel-boxes-child.mjs", import.meta.url))],
    {
      ...SIZE,
      name: "xterm-kitty",
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...env,
        TERM: "xterm-kitty",
        COLORTERM: "truecolor",
        SYTUI_LAYOUT: "pixels",
        SYTUI_TEST_PHASE_GATE: gate,
        SYTUI_TEST_BOXES: boxes,
      },
    },
  );
  const responder = createProbeResponder({
    ...SIZE,
    cellPixelWidth: CELL.width,
    cellPixelHeight: CELL.height,
  });
  try {
    let output = "";
    await new Promise((resolve) => {
      terminal.onData((data) => {
        output = (output + data).slice(-4000);
        const reply = responder.feed(data);
        if (reply) terminal.write(reply);
        // The upload of a frame, not the probe: the app now draws on the graphics route.
        const uploads = output.includes("\u001b_Ga=t") || output.includes("\u001b_Ga=T");
        if (uploads && !existsSync(gate)) writeFileSync(gate, "");
      });
      terminal.onExit(resolve);
    });
    assert.ok(existsSync(boxes), `the app ended early: ${output.slice(-600)}`);
    return JSON.parse(readFileSync(boxes, "utf8"));
  } finally {
    terminal.kill("SIGKILL");
    removeOwnedDirectory(directory);
  }
}

const edges = ([x, y, width, height]) => [x, y, x + width, y + height];

/** How far the edges of a box are from Chrome's at most, in pixels. */
function difference(chrome, sytui) {
  assert.ok(sytui, "a box without pixels: the run stayed on the cell route");
  const theirs = edges(chrome);
  return Math.max(...edges(sytui).map((edge, index) => Math.abs(edge - theirs[index])));
}

test("every flex and grid box stands on Chrome's pixels", { skip }, async () => {
  const ours = await measured();
  const pixels = stored("layout-pixels");
  const wrong = [];
  for (const { id, chrome } of stored("layout")) {
    for (const [node, [column, row, columns, rows]] of Object.entries(chrome)) {
      // Stored apart only where Chrome's box does not end on the cells.
      const box = pixels[id]?.[node] ?? [
        column * CELL.width,
        row * CELL.height,
        columns * CELL.width,
        rows * CELL.height,
      ];
      const sytui = ours[id][node];
      if (difference(box, sytui) > ROUNDING) wrong.push({ id, node, chrome: box, sytui });
    }
  }
  assert.deepEqual(wrong, []);
});
