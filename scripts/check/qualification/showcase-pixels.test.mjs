// Pixel visual regression of showcase pages on the Kitty route. Each page opens under the
// PTY harness and the screen it left is composed into one image: every cell's background colour,
// then the placements still on screen in stacking order (crop, pixel offset and scaling applied).
// Glyphs are not drawn; the cell text of the same screen is checked separately by the other suites.
// The image is compared with a PNG golden a person can open. After an intended visual change run
// with `SYTUI_QUAL_UPDATE=1`, look at the PNGs, and commit them.
//
// Requires `npm run build` (the showcase dist) and the native host build.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  afterDrawn,
  appNode,
  CONTENT_UPLOAD,
  ptyUnavailableReason,
  REPOSITORY_ROOT,
  runInPty,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { decodeRgbaUploads, parseGraphicsStream } from "./kitty-model.mjs";
import { decodePng, encodePng } from "./png.mjs";
import { renderCells, renderStyledCells } from "./screen-model.mjs";

const SHOWCASE_MAIN = join(REPOSITORY_ROOT, "showcase", "dist", "main.js");
const GOLDEN_DIRECTORY = join(
  REPOSITORY_ROOT,
  "scripts",
  "check",
  "qualification",
  "fixtures",
  "golden",
);
const skip =
  ptyUnavailableReason() ??
  (existsSync(SHOWCASE_MAIN) ? false : "build showcase first (npm run build)");

// The usual harness size, and a large window with large cells (169x54 at 17x37 px).
const STANDARD = { columns: 150, rows: 45, cell: { width: 10, height: 22 } };
const LARGE = { columns: 169, rows: 54, cell: { width: 17, height: 37 } };
const CLICK_LIGHT = "\u001b[<0;146;1M\u001b[<0;146;1m";
const WHEEL_DOWN = "\u001b[<65;80;20M";
/**
 * The filter text that opens each page, a line only that state shows, and the screen it runs on.
 * A `variant` names a state reached by sending `after` once the page opened.
 */
const PAGES = [
  {
    slug: "button",
    filter: "button",
    shows: "A pressable control activated by Enter",
    screen: STANDARD,
  },
  {
    slug: "button",
    variant: "light",
    filter: "button",
    after: [CLICK_LIGHT],
    shows: "A pressable control activated by Enter",
    screen: STANDARD,
  },
  {
    slug: "table",
    variant: "scrolled",
    filter: "table",
    after: [WHEEL_DOWN.repeat(12)],
    shows: "Sorted, with a row action",
    screen: STANDARD,
  },
  { slug: "slider", filter: "sl", shows: "Picks a number or a range", screen: STANDARD },
  { slug: "switch", filter: "switch", shows: "Switch", screen: STANDARD },
  {
    slug: "datepicker",
    filter: "datepicker",
    shows: "Alt+ArrowDown opens the calendar",
    screen: LARGE,
  },
];

function open(page) {
  const run = runInPty([appNode() ?? "node", SHOWCASE_MAIN], {
    cols: page.screen.columns,
    rows: page.screen.rows,
    cellPixelWidth: page.screen.cell.width,
    cellPixelHeight: page.screen.cell.height,
    term: "xterm-kitty",
    env: { COLORTERM: "truecolor" },
    steps: [
      afterDrawn({ send: page.filter }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
      afterDrawn({ send: "\r" }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
      ...(page.after ?? []).map((send) =>
        afterDrawn({ send }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
      ),
      afterDrawn({ send: "\u0003" }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
    ],
    timeoutSeconds: 90,
    gapMs: 50,
  });
  assert.equal(run.exit, 0, "Ctrl-C exits cleanly");
  return run;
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

/** The screen as drawn just before the quit key: cell backgrounds, then the images over them. */
function compose(run, screen) {
  const cell = screen.cell;
  const width = screen.columns * cell.width;
  const height = screen.rows * cell.height;
  const drawn = run.transcript.subarray(0, run.stepOffsets.at(-1).offset);
  const canvas = Buffer.alloc(width * height * 4);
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
        for (let channel = 0; channel < 3; channel += 1) {
          canvas[to + channel] = Math.round(
            (upload.rgba[from + channel] * alpha + canvas[to + channel] * (255 - alpha)) / 255,
          );
        }
      }
    }
  }
  return { width, height, rgba: canvas };
}

/** How many pixels of two equally sized images differ. */
function differingPixels(left, right) {
  let count = 0;
  for (let at = 0; at < left.length; at += 4) {
    if (left.readUInt32BE(at) !== right.readUInt32BE(at)) count += 1;
  }
  return count;
}

const nameOf = (page) => (page.variant === undefined ? page.slug : `${page.slug}-${page.variant}`);

/** Compare `image` with the page's golden; a mismatch leaves this run's image beside its message. */
function assertGolden(page, image) {
  const size = `${String(page.screen.columns)}x${String(page.screen.rows)}`;
  const golden = join(GOLDEN_DIRECTORY, `showcase-${nameOf(page)}-${size}.png`);
  if (process.env.SYTUI_QUAL_UPDATE === "1") {
    writeFileSync(golden, encodePng(image.width, image.height, image.rgba));
  }
  const expected = decodePng(readFileSync(golden));
  assert.deepEqual([expected.width, expected.height], [image.width, image.height]);
  const differing = differingPixels(image.rgba, expected.rgba);
  if (differing === 0) return;
  const actual = join(mkdtempSync(join(tmpdir(), "sytui-pixels-")), `${nameOf(page)}.actual.png`);
  writeFileSync(actual, encodePng(image.width, image.height, image.rgba));
  assert.fail(`${String(differing)} pixels differ from ${golden}; this run: ${actual}`);
}

for (const page of PAGES) {
  const size = `${String(page.screen.columns)}x${String(page.screen.rows)}`;
  void test(
    `the ${nameOf(page)} page keeps its pixels on the Kitty route at ${size}`,
    { skip },
    () => {
      const run = open(page);
      const drawn = run.transcript.subarray(0, run.stepOffsets.at(-1).offset);
      assert.ok(
        renderCells(drawn, page.screen).some((line) => line.includes(page.shows)),
        `the ${nameOf(page)} page is open`,
      );
      assertGolden(page, compose(run, page.screen));
    },
  );
}
