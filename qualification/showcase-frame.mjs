// Shared by the showcase qualification suites: open the built showcase under the PTY harness and
// compose the screen it left into one image to measure.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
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
import { decodeRgbaUploads, parseGraphicsStream, shownRect } from "./kitty-model.mjs";
import { renderStyledCells } from "./screen-model.mjs";

export const SHOWCASE_MAIN = join(REPOSITORY_ROOT, "showcase", "dist", "main.js");
export const skip = skipOrRequire(
  ptyUnavailableReason() ??
    (existsSync(SHOWCASE_MAIN) ? undefined : "build showcase first (pnpm run build)"),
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
    const shown = shownRect(command, upload, cell);
    const { crop } = shown;
    const originX = shown.left;
    const originY = shown.top;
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
