// Qualification of the showcase component docs on the Kitty route: the built
// example opens its first doc page at 80x24 under the PTY harness, once as a Kitty-class
// terminal and once forced to the cell route. Per run:
//   - the Kitty route uploads clean graphics (protocol replay, surfaces below text, every image
//     retired at exit) and carries the theme colours of the page in its pixels;
//   - both routes keep the page's text anchors on the same cells;
//   - the forced cell route sends no graphics bytes.
//
// Requires `npm run build` (the example's dist) and the native host build.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  afterDrawn,
  appNode,
  CELLS_PAINTED,
  CONTENT_UPLOAD,
  ptyUnavailableReason,
  REPOSITORY_ROOT,
  runInPty,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { decodeRgbaUploads, replayGraphics } from "./kitty-model.mjs";
import { renderCells } from "./screen-model.mjs";

const SHOWCASE_MAIN = join(REPOSITORY_ROOT, "showcase", "dist", "main.js");
const skip =
  ptyUnavailableReason() ??
  (existsSync(SHOWCASE_MAIN) ? false : "build showcase first (npm run build)");

const COLUMNS = 80;
const ROWS = 24;
const VIEWPORT = { columns: COLUMNS, rows: ROWS };
const ALT_SCREEN_EXIT = "\u001b[?1049l";
const ANCHORS = ["SyTUI showcase", "Actions", "Selection", "Tab moves between regions"];

const runs = new Map();
function showcase(cell) {
  if (!runs.has(cell)) {
    const ready = cell ? CELLS_PAINTED : CONTENT_UPLOAD;
    runs.set(
      cell,
      runInPty([appNode() ?? "node", SHOWCASE_MAIN], {
        cols: COLUMNS,
        rows: ROWS,
        term: cell ? "xterm-256color" : "xterm-kitty",
        env: cell ? { SYTUI_RENDERER: "cell", COLORTERM: "truecolor" } : { COLORTERM: "truecolor" },
        steps: [afterDrawn({ send: "\u0003" }, ready, SETTLED_QUIET_SECONDS)],
        timeoutSeconds: 90,
        gapMs: 50,
      }),
    );
  }
  return runs.get(cell);
}

function locate(rows, needle) {
  const row = rows.findIndex((line) => line.includes(needle));
  assert.ok(row >= 0, `${needle} is on screen`);
  return { row, col: rows[row].indexOf(needle) };
}

/** Opaque pixels of `#rrggbb` over the uploads still resident when the page was last drawn. */
function countColor(run, hex) {
  const quit = run.stepOffsets.at(-1).offset;
  const replay = replayGraphics(
    run.transcript.subarray(0, quit),
    VIEWPORT,
    run.frameBoundaries.filter((boundary) => boundary < quit),
  );
  const resident = new Set(replay.leftoverImages);
  const target = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  let count = 0;
  for (const [id, { rgba }] of decodeRgbaUploads(run.transcript)) {
    if (!resident.has(id)) continue;
    for (let at = 0; at < rgba.length; at += 4) {
      if (
        rgba[at + 3] === 255 &&
        rgba[at] === target[0] &&
        rgba[at + 1] === target[1] &&
        rgba[at + 2] === target[2]
      ) {
        count += 1;
      }
    }
  }
  return count;
}

void test("showcase doc page at 80x24: Kitty route uploads clean graphics", { skip }, () => {
  const run = showcase(false);
  assert.equal(run.exit, 0, "Ctrl-C exits cleanly");
  const replay = replayGraphics(run.transcript, VIEWPORT, run.frameBoundaries);
  assert.deepEqual(replay.violations, []);
  assert.deepEqual(replay.unmodelled, []);
  assert.deepEqual(
    [replay.leftoverImages, replay.leftoverPlacements],
    [[], []],
    "exit retires every image",
  );
  assert.ok(run.transcript.toString("latin1").endsWith(ALT_SCREEN_EXIT));
  const surfaces = replay.placementHistory.filter((spec) => spec.content);
  assert.ok(surfaces.length >= 1, "the page uploaded its surfaces");
  for (const spec of surfaces) {
    assert.ok(spec.z < 0, `surface ${spec.id} sits below text (z=${spec.z})`);
    assert.ok(spec.row + spec.r - 1 <= ROWS && spec.col + spec.c - 1 <= COLUMNS);
  }
});

void test("showcase doc page at 80x24: pixels carry the theme colours", { skip }, async () => {
  const { DEFAULT_COMPONENT_THEME } = await import("sytui");
  const run = showcase(false);
  // The page as drawn today: cards and the primary button are pixel surfaces; nothing on it is bordered.
  for (const token of ["--color-card", "--color-primary"]) {
    const color = DEFAULT_COMPONENT_THEME[token];
    assert.ok(countColor(run, color) > 50, `${token} ${color} is in the uploaded pixels`);
  }
});

void test("showcase doc page at 80x24: routes keep identical structure", { skip }, () => {
  const kitty = renderCells(showcase(false).transcript, VIEWPORT);
  const cell = renderCells(showcase(true).transcript, VIEWPORT);
  for (const anchor of ANCHORS) {
    assert.deepEqual(
      locate(kitty, anchor),
      locate(cell, anchor),
      `${anchor} sits at the same cell on both routes`,
    );
  }
});

void test("showcase doc page at 80x24: forced cell route sends no graphics", { skip }, () => {
  const run = showcase(true);
  assert.equal(run.exit, 0);
  assert.ok(!run.transcript.toString("latin1").includes("\u001b_G"), "no Kitty graphics bytes");
});
