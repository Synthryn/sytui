// Pixel assertions over a terminal window screenshot (PNG), via ImageMagick.
import { spawnSync } from "node:child_process";

const probe = (command) => spawnSync(command, ["-version"], { encoding: "utf8" }).status === 0;

let detected;

/** ImageMagick 7 ships `magick`; 6 (Debian) ships `convert` and `identify`. */
export function imageMagick() {
  if (detected === undefined) {
    if (probe("magick")) {
      detected = { convert: ["magick"], identify: ["magick", "identify"] };
    } else if (probe("convert") && probe("identify")) {
      detected = { convert: ["convert"], identify: ["identify"] };
    } else {
      detected = null;
    }
  }
  return detected ?? undefined;
}

/** True when ImageMagick can sample pixels. */
export function magickAvailable() {
  return imageMagick() !== undefined;
}

export function imageSize(path) {
  const [command, ...prefix] = imageMagick().identify;
  const run = spawnSync(command, [...prefix, "-format", "%w %h", path], { encoding: "utf8" });
  if (run.status !== 0) {
    throw new Error(`magick identify failed: ${run.stderr}`);
  }
  const [width, height] = run.stdout.trim().split(" ").map(Number);
  return { width, height };
}

/** RGB triple at pixel (x, y). */
export function samplePixel(path, x, y) {
  const [command, ...prefix] = imageMagick().convert;
  const run = spawnSync(
    command,
    [
      ...prefix,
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
