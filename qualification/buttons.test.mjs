// A one-row Button with rounded corners on the Kitty route shows its label
// exactly once: either as visible cells with no raster text over them, or as
// concealed blank cells with a single raster copy over those same cells.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ptySkip, runScenario } from "./harness.mjs";
import { decodeRgbaUploads, replayGraphics } from "./kitty-model.mjs";
import { renderCells, renderConcealedMask } from "./screen-model.mjs";

const skip = ptySkip();
const VIEWPORT = Object.freeze({ columns: 100, rows: 30 });
// pty-run answers the cell-size queries with these pixels.
const CELL = Object.freeze({ width: 10, height: 22 });

/** Zero-based row and column of `label` on the cell grid. */
function locate(rows, label) {
  const row = rows.findIndex((line) => line.includes(label));
  assert.ok(row >= 0, `${label} is on the cell grid`);
  return { row, col: rows[row].indexOf(label) };
}

/** Light, opaque (glyph) pixels of `upload` inside one cell-aligned screen rectangle. */
function inkIn(upload, placement, rect) {
  const cellW = upload.width / placement.c;
  const cellH = upload.height / placement.r;
  const left = Math.round((rect.col + 1 - placement.col) * cellW);
  const top = Math.round((rect.row + 1 - placement.row) * cellH);
  const right = Math.round(left + rect.columns * cellW);
  const bottom = Math.round(top + rect.rows * cellH);
  const ink = [];
  for (let y = Math.max(0, top); y < Math.min(upload.height, bottom); y += 1) {
    for (let x = Math.max(0, left); x < Math.min(upload.width, right); x += 1) {
      const at = (y * upload.width + x) * 4;
      const [r, g, b, a] = upload.rgba.subarray(at, at + 4);
      if (a > 200 && Math.min(r, g, b) > 150) {
        ink.push({ x: x - left, y: y - top });
      }
    }
  }
  return ink;
}

void test("a one-row rounded button label is shown once, never as two copies", { skip }, () => {
  const run = runScenario("buttons");
  assert.equal(run.exit, 0);
  const replay = replayGraphics(run.transcript, VIEWPORT, run.frameBoundaries);
  assert.deepEqual(replay.violations, []);
  const surfaces = replay.placementHistory.filter((spec) => spec.content && spec.c > 0);
  assert.ok(surfaces.length >= 1, "the buttons reach the terminal as surfaces");
  const uploads = decodeRgbaUploads(run.transcript);
  const all = renderCells(run.transcript, VIEWPORT);
  const concealed = renderConcealedMask(run.transcript, VIEWPORT);
  // Kitty ignores SGR 8: a glyph written under a raster copy would show twice.
  assert.ok(!all.join("\n").includes("Faded"), "a label the surface draws is not written as cells");

  const copies = {};
  // The title above the buttons is sans text: a surface draws it over concealed cells, so only
  // the buttons' row can hold the faded label's five concealed cells.
  const buttons = all.findIndex((line) => line.includes("Plain"));
  const labels = {
    Plain: all,
    Faded: concealed.map((line, at) => (at === buttons ? line.replaceAll("#####", "Faded") : line)),
  };
  for (const [label, rows] of Object.entries(labels)) {
    const { row, col } = locate(rows, label);
    const mask = concealed[row].slice(col, col + label.length).trim();
    const hidden = mask === "#".repeat(label.length) ? label : mask;
    assert.ok(
      hidden === "" || hidden === label,
      `${label}: its cells are all concealed or all visible, got ${JSON.stringify(hidden)}`,
    );
    // Over the label's own cells, across the row of the button that holds them.
    const rect = { row, col, columns: label.length, rows: 1 };
    const wide = { row, col: col - 2, columns: label.length + 4, rows: 1 };
    const inLabel = [];
    const outsideLabel = [];
    for (const placement of surfaces) {
      const upload = uploads.get(placement.id);
      if (!upload) {
        continue;
      }
      inLabel.push(...inkIn(upload, placement, rect));
      outsideLabel.push(...inkIn(upload, placement, wide));
    }
    copies[label] = { concealed: hidden === label, ink: inLabel.length };
    assert.equal(
      outsideLabel.length,
      inLabel.length,
      `${label}: no raster glyphs beside its own cells`,
    );
    if (hidden === label) {
      assert.ok(inLabel.length > 0, `${label}: concealed cells have a raster copy`);
      const { width, height } = CELL;
      assert.ok(
        inLabel.every(({ x, y }) => x < label.length * width && y < height),
        `${label}: the raster copy stays inside the label's cells`,
      );
    } else {
      assert.equal(inLabel.length, 0, `${label}: visible cells carry no raster text on top`);
    }
  }
  assert.equal(copies.Plain.concealed, false, "a plain one-row label stays on cells");
  assert.equal(copies.Faded.concealed, true, "a faded label is drawn by the surface");
});
