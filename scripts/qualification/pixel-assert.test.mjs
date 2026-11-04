import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { assertCardPixels, imageMagick, magickAvailable } from "./pixel-assert.mjs";

const dir = mkdtempSync(join(tmpdir(), "sytui-pixel-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const skip = magickAvailable() ? false : "ImageMagick is not installed";

function render(name, draw) {
  const path = join(dir, name);
  const [command, ...prefix] = imageMagick().convert;
  const run = spawnSync(command, [...prefix, "-size", "1000x600", "xc:#101018", ...draw, path]);
  assert.equal(run.status, 0);
  return path;
}

// 100x30 grid, 10x20 px cells; card at cells col 11,row 6 spanning 30x8
// => pixel rect x 100..399, y 100..259.
const grid = { columns: 100, rows: 30 };
const card = { col: 11, row: 6, c: 30, r: 8 };

void test(
  "a painted card is distinguished from the canvas at its cell coordinates",
  { skip },
  () => {
    const path = render("card.png", ["-fill", "#303050", "-draw", "rectangle 100,100 399,259"]);
    const result = assertCardPixels(path, grid, card);
    assert.equal(result.cardDiffersFromCanvas, true);
    assert.deepEqual(result.center, [48, 48, 80]);
    assert.equal(result.cornerMatchesCanvas, false);
  },
);

void test(
  "a missing card (card drawn elsewhere) fails the assertion; rounded corners are seen",
  { skip },
  () => {
    const elsewhere = render("elsewhere.png", [
      "-fill",
      "#303050",
      "-draw",
      "rectangle 600,400 800,500",
    ]);
    assert.equal(assertCardPixels(elsewhere, grid, card).cardDiffersFromCanvas, false);
    const rounded = render("rounded.png", [
      "-fill",
      "#303050",
      "-draw",
      "roundrectangle 100,100 399,259 40,40",
    ]);
    const result = assertCardPixels(rounded, grid, card);
    assert.equal(result.cardDiffersFromCanvas, true);
    assert.equal(result.cornerMatchesCanvas, true);
  },
);
