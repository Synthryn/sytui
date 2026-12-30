/**
 * Where text stands on the graphics route, read from the pixels a model terminal composes:
 * layout is in whole rows there, so only the picture shows whether content is centred.
 */
import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import { createProbeResponder } from "../../../scripts/bench/pty-latency/probes.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { Model } from "./support/render-property/model.mjs";

const COLUMNS = 40;
const ROWS = 34;
const CELL = { cw: 8, ch: 16 };
const QUIET_MS = 1500;
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** The composed pictures once the app has drawn them and gone quiet. */
async function draw() {
  // A multiplexer, SSH or a forced renderer would select the cell route.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_RENDERER)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn(
    process.execPath,
    [fileURLToPath(new URL("./pixel-alignment-child.mjs", import.meta.url))],
    {
      cols: COLUMNS,
      rows: ROWS,
      name: "xterm-kitty",
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...env, TERM: "xterm-kitty", COLORTERM: "truecolor" },
    },
  );
  const responder = createProbeResponder({
    cols: COLUMNS,
    rows: ROWS,
    cellPixelWidth: CELL.cw,
    cellPixelHeight: CELL.ch,
  });
  const model = new Model(COLUMNS, ROWS, CELL);
  let fed = Promise.resolve();
  let output = "";
  let quiet;
  try {
    await new Promise((resolve, reject) => {
      terminal.onData((data) => {
        const text = Buffer.from(data).toString("latin1");
        output += text;
        const reply = responder.feed(text);
        if (reply) terminal.write(reply);
        fed = fed.then(() => model.feed(Buffer.from(text, "latin1")));
        clearTimeout(quiet);
        quiet = setTimeout(() => {
          if (model.placements.size > 0) resolve();
          else reject(new Error(`no picture was drawn: ${output.slice(-600)}`));
        }, QUIET_MS);
      });
      terminal.onExit(({ exitCode }) =>
        reject(new Error(`child exited ${exitCode}: ${output.slice(-600)}`)),
      );
    });
    await fed;
    return model.layers();
  } finally {
    clearTimeout(quiet);
    terminal.kill("SIGKILL");
  }
}

/** The colour at a pixel: the picture above the text layer, else the one below it. */
function pixel({ W, lay: [below, above] }, x, y) {
  const at = (y * W + x) * 4;
  const layer = above[at + 3] > 0 ? above : below;
  return layer[at + 3] === 0 ? "" : layer.subarray(at, at + 4).toString("hex");
}

/** Whether a pixel is part of a glyph: every text of the scene is near white. */
function isText(screen, x, y) {
  const colour = pixel(screen, x, y);
  return [0, 2, 4].every((at) => Number.parseInt(colour.slice(at, at + 2), 16) > 160);
}

/** The pixel rows between `top` and `bottom` with text in columns `from` to `to` of cells. */
function inkRows(screen, [from, to], [top, bottom]) {
  const rows = [];
  for (let y = top; y < bottom; y++) {
    for (let x = from * CELL.cw; x < to * CELL.cw; x++) {
      if (!isText(screen, x, y)) continue;
      rows.push(y);
      break;
    }
  }
  return rows;
}

/** The pixel rows a line runs along, right across columns 2 to 26. */
function lines(screen) {
  const found = [];
  for (let y = 0; y < screen.H; y++) {
    const colour = pixel(screen, 2 * CELL.cw, y);
    if (colour === "") continue;
    let x = 2 * CELL.cw;
    while (x < 26 * CELL.cw && pixel(screen, x, y) === colour) x++;
    if (x === 26 * CELL.cw) found.push(y);
  }
  return found;
}

const screen = skip === false ? await draw() : null;

test("a table row's text stands in the middle between its lines", { skip }, () => {
  const bands = [];
  const all = lines(screen);
  // Neighbouring lines bound a row; further apart is another part of the screen.
  for (let index = 1; index < all.length; index++) {
    const [top, bottom] = [all[index - 1] + 1, all[index]];
    const ink = inkRows(screen, [2, 12], [top, bottom]);
    // A row of either size is an even number of cell rows with its line; a last row, which has
    // none, ends at the table's border and is not one.
    if (ink.length > 0 && (bottom - top + 1) % (2 * CELL.ch) === 0) {
      bands.push({ above: ink[0] - top, below: bottom - 1 - ink.at(-1) });
    }
  }
  // The rows of both sizes that have a line above and below.
  assert.ok(bands.length >= 4, `rows found: ${JSON.stringify({ all, bands })}`);
  for (const band of bands) {
    assert.ok(Math.abs(band.above - band.below) <= 4, JSON.stringify(bands));
  }
});

test("a vertical tab's text and its panel's stand on the same line", { skip }, () => {
  // The lowest lines of the screen are the tables'; the tabs are under them.
  const top = lines(screen).at(-1) + CELL.ch;
  const columns = Array.from({ length: COLUMNS }, (_, column) => column).filter(
    (column) => inkRows(screen, [column, column + 1], [top, screen.H]).length > 0,
  );
  const gap = columns.findIndex((column, index) => index > 0 && column > columns[index - 1] + 1);
  const tab = inkRows(screen, [columns[0], columns[gap - 1] + 1], [top, screen.H]);
  const panel = inkRows(screen, [columns[gap], columns.at(-1) + 1], [top, screen.H]);
  assert.ok(gap > 0 && tab.length > 0 && panel.length > 0, JSON.stringify(columns));
  assert.equal(panel.at(-1), tab.at(-1), JSON.stringify({ tab, panel }));
});
