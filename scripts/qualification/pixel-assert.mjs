// Pixel assertions over a terminal window screenshot (PNG), via ImageMagick.
import { spawnSync } from "node:child_process";

/** True when ImageMagick can sample pixels. */
export function magickAvailable() {
  return spawnSync("magick", ["-version"], { encoding: "utf8" }).status === 0;
}

export function imageSize(path) {
  const run = spawnSync("magick", ["identify", "-format", "%w %h", path], { encoding: "utf8" });
  if (run.status !== 0) {
    throw new Error(`magick identify failed: ${run.stderr}`);
  }
  const [width, height] = run.stdout.trim().split(" ").map(Number);
  return { width, height };
}

/** RGB triple at pixel (x, y). */
export function samplePixel(path, x, y) {
  const run = spawnSync(
    "magick",
    [
      path,
      "-crop",
      "1x1+" + String(x) + "+" + String(y),
      "+repage",
      "-format",
      "%[fx:int(255*r+0.5)] %[fx:int(255*g+0.5)] %[fx:int(255*b+0.5)]",
      "info:",
    ],
    { encoding: "utf8" },
  );
  if (run.status !== 0) {
    throw new Error(`magick sample failed: ${run.stderr}`);
  }
  return run.stdout.trim().split(" ").map(Number);
}

export function colorDistance(a, b) {
  return Math.max(...a.map((channel, index) => Math.abs(channel - b[index])));
}

/**
 * Check that a card rectangle (in 1-based cells, as placed by the app) is
 * painted differently from the canvas outside it.
 * @param {string} path screenshot with no window chrome or padding
 * @param {{ columns: number, rows: number }} grid
 * @param {{ row: number, col: number, c: number, r: number }} card
 */
export function assertCardPixels(path, grid, card) {
  const { width, height } = imageSize(path);
  const cellW = width / grid.columns;
  const cellH = height / grid.rows;
  const left = (card.col - 1) * cellW;
  const top = (card.row - 1) * cellH;
  const center = samplePixel(
    path,
    Math.round(left + (card.c * cellW) / 2),
    Math.round(top + (card.r * cellH) / 2),
  );
  const outside = samplePixel(
    path,
    Math.max(1, Math.round(left - cellW * 0.5)),
    Math.round(top + (card.r * cellH) / 2),
  );
  const corner = samplePixel(path, Math.round(left + 1), Math.round(top + 1));
  const separation = colorDistance(center, outside);
  return {
    cellPx: { width: cellW, height: cellH },
    center,
    outside,
    corner,
    separation,
    cardDiffersFromCanvas: separation >= 8,
    cornerMatchesCanvas: colorDistance(corner, outside) < 8,
  };
}
