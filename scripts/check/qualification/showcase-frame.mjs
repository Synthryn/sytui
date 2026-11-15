// Shared by the showcase pixel suites: open the built showcase under the PTY harness, compose the
// screen it left into one image, and compare that image with a PNG golden.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  afterDrawn,
  appNode,
  CONTENT_UPLOAD,
  ptyUnavailableReason,
  REPOSITORY_ROOT,
  runInPty,
  runInPtyAsync,
  SETTLED_QUIET_SECONDS,
  skipOrRequire,
} from "./harness.mjs";
import { decodeRgbaUploads, parseGraphicsStream } from "./kitty-model.mjs";
import { decodePng, encodePng } from "./png.mjs";
import { renderStyledCells } from "./screen-model.mjs";

export const SHOWCASE_MAIN = join(REPOSITORY_ROOT, "showcase", "dist", "main.js");
export const GOLDEN_DIRECTORY = join(
  REPOSITORY_ROOT,
  "scripts",
  "check",
  "qualification",
  "fixtures",
  "golden",
);
export const skip = skipOrRequire(
  ptyUnavailableReason() ??
    (existsSync(SHOWCASE_MAIN) ? undefined : "build showcase first (npm run build)"),
);

/** The usual harness size. */
export const STANDARD = { columns: 150, rows: 45, cell: { width: 10, height: 22 } };

function showcaseRun(screen, args, sends) {
  return [
    [appNode() ?? "node", SHOWCASE_MAIN, ...args],
    {
      cols: screen.columns,
      rows: screen.rows,
      cellPixelWidth: screen.cell.width,
      cellPixelHeight: screen.cell.height,
      term: "xterm-kitty",
      env: { COLORTERM: "truecolor" },
      steps: [...sends, "\u0003"].map((send) =>
        afterDrawn({ send }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
      ),
      timeoutSeconds: 90,
      gapMs: 50,
    },
  ];
}

function exitedCleanly(run) {
  assert.equal(run.exit, 0, "Ctrl-C exits cleanly");
  return run;
}

/**
 * Run the showcase with `args` on `screen`, send each of `sends` once the frame before it settled,
 * then quit. The run's last step offset is where the quit key went in.
 */
export function openShowcase(screen, args, sends) {
  return exitedCleanly(runInPty(...showcaseRun(screen, args, sends)));
}

/** `openShowcase` without blocking, so one suite can have several showcases open. */
export async function openShowcaseAsync(screen, args, sends) {
  return exitedCleanly(await runInPtyAsync(...showcaseRun(screen, args, sends)));
}

/** The placements on screen after `commands`, lowest first: a delete takes its image's away. */
function livePlacements(commands) {
  const live = new Map();
  for (const command of commands) {
    if (command.action === "p" && command.row !== undefined) {
      live.set(`${String(command.imageId)}:${String(command.placementId)}`, command);
    } else if (command.action === "d") {
      const scope = String(command.keys.d ?? "a").toLowerCase();
      for (const [key, placed] of live) {
        const sameImage = scope === "a" || placed.imageId === command.imageId;
        const samePlacement =
          scope === "a" ||
          command.placementId === undefined ||
          placed.placementId === command.placementId;
        if (sameImage && samePlacement) live.delete(key);
      }
    }
  }
  return [...live.values()].toSorted(
    (left, right) =>
      Number(left.keys.z ?? 0) - Number(right.keys.z ?? 0) || left.offset - right.offset,
  );
}

/**
 * The screen once the output up to `end` is drawn (by default just before the quit key): cell
 * backgrounds, then the images over them. `placed` is 1 for each pixel an opaque image pixel covers.
 */
export function compose(run, screen, end = run.stepOffsets.at(-1).offset) {
  const cell = screen.cell;
  const width = screen.columns * cell.width;
  const height = screen.rows * cell.height;
  const drawn = run.transcript.subarray(0, end);
  const canvas = Buffer.alloc(width * height * 4);
  const placed = new Uint8Array(width * height);
  for (let at = 3; at < canvas.length; at += 4) canvas[at] = 255;
  renderStyledCells(drawn, screen).backgrounds.forEach((cells, row) => {
    cells.forEach((background, column) => {
      const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/u.exec(background ?? "");
      if (match === null) return;
      const colour = match.slice(1).map((part) => Number.parseInt(part, 16));
      for (let y = row * cell.height; y < (row + 1) * cell.height; y += 1) {
        for (let x = column * cell.width; x < (column + 1) * cell.width; x += 1) {
          canvas.set(colour, (y * width + x) * 4);
        }
      }
    });
  });
  const uploads = decodeRgbaUploads(drawn);
  for (const command of livePlacements(parseGraphicsStream(drawn).commands)) {
    const upload = uploads.get(command.imageId);
    if (upload === undefined) continue;
    const number = (name, fallback) => Number(command.keys[name] ?? fallback);
    const crop = {
      left: number("x", 0),
      top: number("y", 0),
      width: number("w", upload.width),
      height: number("h", upload.height),
    };
    // A placement given a cell box scales its crop to that box; otherwise it shows it 1:1.
    const shown = {
      width: command.keys.c === undefined ? crop.width : number("c", 0) * cell.width,
      height: command.keys.r === undefined ? crop.height : number("r", 0) * cell.height,
    };
    const originX = (command.col - 1) * cell.width + number("X", 0);
    const originY = (command.row - 1) * cell.height + number("Y", 0);
    for (let y = 0; y < shown.height; y += 1) {
      const screenY = originY + y;
      if (screenY < 0 || screenY >= height) continue;
      const sourceY = crop.top + Math.floor((y * crop.height) / shown.height);
      for (let x = 0; x < shown.width; x += 1) {
        const screenX = originX + x;
        if (screenX < 0 || screenX >= width) continue;
        const sourceX = crop.left + Math.floor((x * crop.width) / shown.width);
        const from = (sourceY * upload.width + sourceX) * 4;
        const alpha = upload.rgba[from + 3];
        if (alpha === 0) continue;
        const to = (screenY * width + screenX) * 4;
        if (alpha === 255) placed[to / 4] = 1;
        for (let channel = 0; channel < 3; channel += 1) {
          canvas[to + channel] = Math.round(
            (upload.rgba[from + channel] * alpha + canvas[to + channel] * (255 - alpha)) / 255,
          );
        }
      }
    }
  }
  return { width, height, rgba: canvas, placed };
}

/**
 * `expected`, `actual` and a dimmed `actual` with every differing pixel in magenta, side by side.
 * Returns the count of differing pixels with the picture.
 */
function sideBySide(expected, actual) {
  const { width, height } = actual;
  const rgba = Buffer.alloc(width * 3 * height * 4, 255);
  let differing = 0;
  for (let y = 0; y < height; y += 1) {
    const from = y * width * 4;
    const to = from * 3;
    expected.rgba.copy(rgba, to, from, from + width * 4);
    actual.rgba.copy(rgba, to + width * 4, from, from + width * 4);
    for (let x = 0; x < width * 4; x += 4) {
      const differs = expected.rgba.readUInt32BE(from + x) !== actual.rgba.readUInt32BE(from + x);
      if (differs) differing += 1;
      for (let channel = 0; channel < 3; channel += 1) {
        rgba[to + width * 8 + x + channel] = differs
          ? [255, 0, 255][channel]
          : actual.rgba[from + x + channel] >> 2;
      }
    }
  }
  return { differing, png: encodePng(width * 3, height, rgba) };
}

/**
 * Compare `image` with the PNG at `golden`. A mismatch names `name`, the count of differing
 * pixels and the golden, and leaves this run's image and a side-by-side picture to open.
 * `SYTUI_QUAL_UPDATE=1` rewrites the golden first.
 */
export function assertGolden(golden, name, image) {
  if (process.env.SYTUI_QUAL_UPDATE === "1") {
    writeFileSync(golden, encodePng(image.width, image.height, image.rgba));
  }
  const update = [
    "  if the change is intended, run from the repository root",
    `    SYTUI_QUAL_UPDATE=1 node --test ${relative(REPOSITORY_ROOT, process.argv[1] ?? "")}`,
    "  then look at the PNGs and commit them",
  ].join("\n");
  assert.ok(existsSync(golden), `${name}: no golden at ${golden}\n${update}`);
  const expected = decodePng(readFileSync(golden));
  if (expected.rgba.equals(image.rgba) && expected.width === image.width) return;
  const directory = mkdtempSync(join(tmpdir(), "sytui-pixels-"));
  const actual = join(directory, `${name}.actual.png`);
  writeFileSync(actual, encodePng(image.width, image.height, image.rgba));
  const lines = [`  golden: ${golden}`, `  this run: ${actual}`];
  if (expected.width !== image.width || expected.height !== image.height) {
    assert.fail(
      [
        `${name}: ${String(image.width)}x${String(image.height)} px, the golden is ${String(expected.width)}x${String(expected.height)} px`,
        ...lines,
        update,
      ].join("\n"),
    );
  }
  const compared = sideBySide(expected, image);
  const diff = join(directory, `${name}.diff.png`);
  writeFileSync(diff, compared.png);
  assert.fail(
    [
      `${name}: ${String(compared.differing)} of ${String(image.width * image.height)} pixels differ`,
      ...lines,
      `  side by side (golden | this run | differing pixels in magenta): ${diff}`,
      update,
    ].join("\n"),
  );
}
