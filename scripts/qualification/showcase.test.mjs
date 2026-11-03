// Qualification of the examples/sytui-showcase release dashboard: the built
// example runs under the same PTY harness as the scenario fixture, once as a
// Kitty-class terminal (uploads, placements, no protocol violations, pixels
// that carry the gradient, image and canvas) and once forced to the cell route
// (no graphics bytes, readable goldens at 120 and 80 columns).
//
// Requires `npm run build` (the example's dist) and the native host build.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { appNode, ptyUnavailableReason, REPOSITORY_ROOT, runInPty } from "./harness.mjs";
import { decodeRgbaUploads, replayGraphics } from "./kitty-model.mjs";
import { renderCells, renderStyledCells } from "./screen-model.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SHOWCASE_MAIN = join(REPOSITORY_ROOT, "examples", "sytui-showcase", "dist", "main.js");
const golden = (columns) => join(HERE, "fixtures", "golden", `showcase-cell-${columns}x40.txt`);
const skip =
  ptyUnavailableReason() ??
  (existsSync(SHOWCASE_MAIN) ? false : "build examples/sytui-showcase first (npm run build)");

// The first graphics frame follows the startup probe; the showcase paints a
// large first frame, so give it time to settle before Ctrl-C ends the run.
const SETTLE_SECONDS = 12;
const ROWS = 40;
const ALT_SCREEN_EXIT = "\u001b[?1049l";

/** Anchors drawn as real text on both routes (not concealed under graphics). */
const TEXT_ANCHORS = ["Release 2.4", "Deploy", "Review", "Snooze", "Throughput", "Type and state"];

const runs = new Map();
function showcase(columns, { cell = false } = {}) {
  const key = `${columns}:${cell}`;
  if (!runs.has(key)) {
    runs.set(
      key,
      runInPty([appNode() ?? "node", SHOWCASE_MAIN], {
        cols: columns,
        rows: ROWS,
        term: cell ? "xterm-256color" : "xterm-kitty",
        env: cell ? { SYTUI_RENDERER: "cell", COLORTERM: "truecolor" } : { COLORTERM: "truecolor" },
        steps: [{ at: SETTLE_SECONDS, send: "\u0003" }],
        timeoutSeconds: SETTLE_SECONDS + 15,
      }),
    );
  }
  return runs.get(key);
}

const viewport = (columns) => ({ columns, rows: ROWS });

function locate(rows, needle) {
  const row = rows.findIndex((line) => line.includes(needle));
  assert.ok(row >= 0, `${needle} is on screen`);
  return { row, col: rows[row].indexOf(needle) };
}

/** Count RGBA pixels within `tolerance` of every channel of `[r, g, b]`. */
function countColor(upload, [red, green, blue], tolerance) {
  let count = 0;
  for (let at = 0; at < upload.rgba.length; at += 4) {
    if (
      upload.rgba[at + 3] === 255 &&
      Math.abs(upload.rgba[at] - red) <= tolerance &&
      Math.abs(upload.rgba[at + 1] - green) <= tolerance &&
      Math.abs(upload.rgba[at + 2] - blue) <= tolerance
    ) {
      count += 1;
    }
  }
  return count;
}

const totalColor = (uploads, color, tolerance) =>
  [...uploads.values()].reduce((sum, upload) => sum + countColor(upload, color, tolerance), 0);

for (const columns of [120, 80]) {
  void test(
    `showcase on the Kitty route at ${columns} columns uploads clean graphics`,
    { skip },
    () => {
      const run = showcase(columns);
      const replay = replayGraphics(run.transcript, viewport(columns), run.frameBoundaries);
      assert.equal(run.exit, 0);
      assert.deepEqual(replay.violations, []);
      assert.deepEqual(replay.unmodelled, []);
      // Hero gradient, per-corner cards, shadows, image and canvas are separate surfaces.
      assert.ok(
        replay.contentUploads >= 8,
        `rich surfaces were uploaded (${replay.contentUploads})`,
      );
      const surfaces = replay.placementHistory.filter((spec) => spec.content);
      assert.ok(surfaces.length >= 8);
      for (const spec of surfaces) {
        assert.ok(spec.z < 0, `surface ${spec.id} sits below text (z=${spec.z})`);
        assert.ok(spec.row + spec.r - 1 <= ROWS && spec.col + spec.c - 1 <= columns);
      }
      assert.deepEqual(
        [replay.leftoverImages, replay.leftoverPlacements],
        [[], []],
        "exit retires every image",
      );
      assert.ok(run.transcript.toString("latin1").endsWith(ALT_SCREEN_EXIT));
    },
  );

  void test(
    `showcase pixels carry the gradient, image and chart at ${columns} columns`,
    { skip },
    () => {
      const uploads = decodeRgbaUploads(showcase(columns).transcript);
      // Hero gradient stop `violet-600` (#7c3aed) near its midpoint.
      assert.ok(totalColor(uploads, [124, 58, 237], 14) > 200, "hero gradient pixels");
      // The bundled horizon.png: its pale sun disc (#ffedd5) only exists in the image.
      assert.ok(totalColor(uploads, [255, 237, 213], 24) > 20, "image pixels from horizon.png");
      // The canvas line stroke (#38bdf8, sky-400) anti-aliased core.
      assert.ok(totalColor(uploads, [56, 189, 248], 10) > 40, "canvas stroke pixels");
    },
  );

  void test(`showcase routes keep identical structure at ${columns} columns`, { skip }, () => {
    const kitty = renderCells(showcase(columns).transcript, viewport(columns));
    const cell = renderCells(showcase(columns, { cell: true }).transcript, viewport(columns));
    for (const anchor of TEXT_ANCHORS) {
      assert.deepEqual(
        locate(kitty, anchor),
        locate(cell, anchor),
        `${anchor} sits at the same cell on both routes`,
      );
    }
    const screen = kitty.join("\n");
    assert.ok(
      !screen.includes("horizon art") && !screen.includes("[ art ]"),
      "image fallback is concealed under graphics",
    );
  });

  void test(`showcase forced cell route at ${columns} columns matches the golden`, { skip }, () => {
    const run = showcase(columns, { cell: true });
    assert.equal(run.exit, 0);
    assert.equal(
      replayGraphics(run.transcript, viewport(columns), run.frameBoundaries).commands.length,
      0,
      "SYTUI_RENDERER=cell sends no graphics bytes",
    );
    const rows = `${renderCells(run.transcript, viewport(columns)).join("\n")}\n`;
    if (process.env.SYTUI_QUAL_UPDATE === "1") {
      writeFileSync(golden(columns), rows);
    }
    assert.equal(rows, readFileSync(golden(columns), "utf8"));
    for (const readable of [
      ...TEXT_ANCHORS,
      "Deploys",
      "Incidents",
      "▁▂▂▃▃▄▄▅▅▆▆█",
      columns === 120 ? "[ horizon art ]" : "[ art ]",
    ]) {
      assert.ok(rows.includes(readable), `${readable} is readable on the cell route`);
    }
  });
}

/** `over` at `opacity` on `under`, per channel, as `#rrggbb` channel triples. */
function composite(over, under, opacity) {
  return over.map((channel, index) => Math.round(channel * opacity + under[index] * (1 - opacity)));
}

const hexRgb = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

void test(
  "showcase forced cell route composites the opacity swatches and keeps outlined buttons",
  { skip },
  () => {
    const run = showcase(120, { cell: true });
    const { rows, backgrounds } = renderStyledCells(run.transcript, viewport(120));

    // The four swatches (sky-400 at opacity-100/75/50/25) sit after the "opacity"
    // label on the slate-800 card row; each fades into the card, not its sibling.
    const { row: swatchRow, col: labelColumn } = locate(rows, "opacity  ");
    const card = backgrounds[swatchRow][labelColumn];
    assert.equal(card, "#1d293d", "the swatch row sits on the slate-800 card");
    const swatches = [];
    for (let column = labelColumn + "opacity".length; column < 120; column += 1) {
      const color = backgrounds[swatchRow][column];
      if (color === null || color === card) continue;
      if (swatches.at(-1)?.color === color && swatches.at(-1).end === column)
        swatches.at(-1).end = column + 1;
      else swatches.push({ color, start: column, end: column + 1 });
    }
    swatches.length = Math.min(swatches.length, 4);
    assert.equal(swatches.length, 4, `four distinct swatches: ${JSON.stringify(swatches)}`);
    assert.equal(new Set(swatches.map((swatch) => swatch.color)).size, 4, "the swatches differ");
    const sky = hexRgb("#00bcff");
    const slate = hexRgb(card);
    for (const [index, opacity] of [1, 0.75, 0.5, 0.25].entries()) {
      const actual = hexRgb(swatches[index].color);
      composite(sky, slate, opacity).forEach((expected, channel) => {
        assert.ok(
          Math.abs(actual[channel] - expected) <= 2,
          `swatch ${index} at ${opacity}: ${swatches[index].color} vs ${composite(sky, slate, opacity)}`,
        );
      });
    }

    // Outlined buttons keep their border on cells: rounded corners and lines
    // on the rows around the label, over the one-cell padding.
    for (const label of ["Snooze", "open rail"]) {
      const { row, col } = locate(rows, label);
      const edge = (rowIndex) => rows[rowIndex].slice(col - 1);
      assert.match(edge(row - 1), /^╭─+╮/u, `${label} top border: ${edge(row - 1)}`);
      assert.match(edge(row + 1), /^╰─+╯/u, `${label} bottom border: ${edge(row + 1)}`);
      assert.equal(rows[row][col - 1], "│", `${label} left border`);
    }
  },
);
