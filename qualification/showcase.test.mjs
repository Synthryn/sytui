// Qualification of the showcase component docs on the Kitty route: the built
// example opens its first doc page at 80x24 under the PTY harness, once as a Kitty-class
// terminal and once forced to the cell route. Per run:
//   - the Kitty route uploads clean graphics (protocol replay, surfaces below text, every image
//     retired at exit) and carries the theme colours of the page in its pixels;
//   - both routes keep the page's text anchors on the same cells;
//   - the forced cell route sends no graphics bytes.
// The media pages (Canvas, Chart, Image, TerminalSurface) open at 150x45 on both routes: the Kitty
// route shows the pixels and not the cell fallback, the cell route the fallback and no graphics,
// and every label of the demo is shown exactly once on either route (cell text, or for proportional
// labels one concealed surface over the cells where the cell route writes it).
//
// Requires `pnpm run build` (the example's dist) and the native host build.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  afterDrawn,
  appNode,
  CELLS_PAINTED,
  CONTENT_UPLOAD,
  runInPty,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { decodeRgbaUploads, replayGraphics } from "./kitty-model.mjs";
import { renderCells, renderConcealedMask } from "./screen-model.mjs";
import { compose, SHOWCASE_MAIN, skip, STANDARD } from "./showcase-frame.mjs";

const COLUMNS = 80;
const ROWS = 24;
const VIEWPORT = { columns: COLUMNS, rows: ROWS };
const ALT_SCREEN_EXIT = "\u001b[?1049l";
// At 80 columns the sidebar folds behind Menu; the page title is scaled only on the Kitty route.
const ANCHORS = ["SyTUI", "Menu", "Search", "^C quit"];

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
  // The showcase opens on its dark theme, not the library default.
  const { THEMES } = await import("sytui-showcase");
  const run = showcase(false);
  // The page as drawn today: cards and the primary button are pixel surfaces; nothing on it is bordered.
  for (const token of ["--color-card", "--color-primary"]) {
    const color = THEMES.dark[token];
    assert.ok(countColor(run, color) > 50, `${token} ${color} is in the uploaded pixels`);
  }
});

void test("showcase doc page at 80x24: routes keep identical structure", { skip }, () => {
  const run = showcase(false);
  const kitty = renderCells(run.transcript, VIEWPORT);
  const cell = renderCells(showcase(true).transcript, VIEWPORT);
  const quit = run.stepOffsets.at(-1).offset;
  const surfaces = replayGraphics(
    run.transcript.subarray(0, quit),
    VIEWPORT,
    run.frameBoundaries.filter((boundary) => boundary < quit),
  ).livePlacements.filter((spec) => spec.content);
  for (const anchor of ANCHORS) {
    const expected = locate(cell, anchor);
    if (kitty.some((line) => line.includes(anchor))) {
      assert.deepEqual(
        locate(kitty, anchor),
        expected,
        `${anchor} sits at the same cell on both routes`,
      );
    } else {
      // Sans text is pixels: a surface of its row holds the cell where the cell route writes the
      // text (placements are 1-based; a surface rounds out to whole cells, a line may be one
      // surface).
      assert.ok(
        surfaces.some(
          (spec) =>
            spec.row === expected.row + 1 &&
            spec.col - 1 <= expected.col + 1 &&
            expected.col < spec.col - 1 + spec.c,
        ),
        `${anchor} is a surface placed at the cell the cell route writes it in`,
      );
    }
  }
});

void test("showcase doc page at 80x24: forced cell route sends no graphics", { skip }, () => {
  const run = showcase(true);
  assert.equal(run.exit, 0);
  assert.ok(!run.transcript.toString("latin1").includes("\u001b_G"), "no Kitty graphics bytes");
});

// The page column starts right of the component list.
const PAGE_COLUMN = 30;
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The pixel box (right and bottom exclusive) of the opaque `colour` pixels of the demo, or null. */
function colourBox({ image, top, bottom }, colour) {
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1, peak: -1 };
  for (let y = top; y < bottom; y += 1) {
    for (let x = PAGE_COLUMN * STANDARD.cell.width; x < image.width; x += 1) {
      const at = y * image.width + x;
      if (image.placed[at] !== 1) continue;
      if (colour.some((part, channel) => image.rgba[at * 4 + channel] !== part)) continue;
      // The first pixel met is the highest: where the colour peaks.
      if (box.peak < 0) box.peak = x;
      box.left = Math.min(box.left, x);
      box.top = Math.min(box.top, y);
      box.right = Math.max(box.right, x + 1);
      box.bottom = Math.max(box.bottom, y + 1);
    }
  }
  return box.right < 0 ? null : box;
}

const near = (actual, expected, tolerance, message) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message}: ${String(actual)} is not within ${String(tolerance)} of ${String(expected)}`,
  );

/**
 * Each media page: the slug that opens it, the end of its description and the start of its
 * source (the demo is between them), the text its demo shows on both routes, the text only the
 * cell fallback shows, and what the Kitty route's pixels must show.
 */
const MEDIA_PAGES = [
  {
    name: "Canvas",
    slug: "canvas",
    describes: "everywhere else.",
    source: "// A dusk landscape",
    labels: [],
    fallback: "[a sun setting behind three ranges of hills]",
    pixels(demo) {
      const sky = colourBox(demo, [0x0f, 0x17, 0x2a]);
      const sun = colourBox(demo, [0xfb, 0xbf, 0x24]);
      assert.ok(sky !== null && sun !== null, "the sky and the sun are drawn");
      assert.equal(
        sky.right - sky.left,
        48 * STANDARD.cell.width,
        "the drawing fills its 48 cells",
      );
      // The sun's centre is at 286 of the drawing's 384 logical pixels.
      near(
        (sun.left + sun.right) / 2 - sky.left,
        (286 / 384) * (sky.right - sky.left),
        2,
        "the sun's place across the drawing",
      );
    },
  },
  {
    name: "Chart",
    slug: "chart",
    describes: "labelled the same way.",
    source: "const point = (label",
    labels: ["Visits", "Sign-ups", "300", "200", "100", ...WEEK],
    // The legend and the axes are proportional UI text: the Kitty route draws them as surfaces
    // over concealed cells, so their words are pixels there and their places are the proof.
    proportional: true,
    pixels(demo) {
      const visits = colourBox(demo, [99, 102, 241]);
      assert.ok(visits !== null, "the Visits line is drawn");
      assert.ok(colourBox(demo, [45, 212, 191]) !== null, "the Sign-ups line is drawn");
      // Visits peaks on Sunday, the last sample: its highest pixel is over that label.
      const row = demo.cell.rows.find((line) => line.includes("Sun")) ?? "";
      near(
        visits.peak,
        (PAGE_COLUMN + row.indexOf("Sun") + 1.5) * STANDARD.cell.width,
        1.5 * STANDARD.cell.width,
        "the peak of the Visits line, over the Sun label",
      );
    },
  },
  {
    name: "Image",
    slug: "image",
    describes: "A PNG or JPEG in a box",
    source: "// PHOTO_JPEG is the base64",
    labels: [],
    fallback: "[a lake at dusk under mountain ridges]",
    pixels({ image, top, bottom }) {
      const colours = new Set();
      for (let at = top * image.width; at < bottom * image.width; at += 1) {
        if (image.placed[at] === 1) colours.add(image.rgba.readUIntBE(at * 4, 3));
      }
      // A photograph has thousands of colours; the page around it a handful.
      assert.ok(colours.size >= 200, `the picture is drawn: ${String(colours.size)} colours`);
    },
  },
  {
    name: "TerminalSurface",
    slug: "terminal-surface",
    describes: "Shows a child terminal",
    source: "// `frame` is a CellFrame",
    labels: [
      "app on main $ npm test",
      "PASS  test/router.test.ts         (12 tests)   184ms",
      "PASS  test/session.test.ts        (31 tests)   406ms",
      "WARN  test/cache.test.ts: 1 test skipped",
      "PASS  test/render.test.ts         (48 tests)   1.21s",
      "Tests  91 passed | 1 skipped (92)",
    ],
    // The surface is cell text on both routes: there are no pixels to show.
    pixels() {},
  },
];

/** Rows under the page header (the search bar sits in the first four) that hold concealed cells. */
const HEADER_ROWS = 4;

/** The last row of the second run of consecutive concealed rows below the header, or -1. */
function descriptionEnd(mask) {
  let runsSeen = 0;
  let end = -1;
  for (let row = HEADER_ROWS; row < mask.length; row += 1) {
    if (mask[row] === "") continue;
    if (row === HEADER_ROWS || mask[row - 1] === "") runsSeen += 1;
    if (runsSeen === 2) end = row;
    else if (runsSeen > 2) break;
  }
  return end;
}

/**
 * The page on one route, as the screen it left before the quit key. It is opened by its slug
 * argument: nothing is typed while the terminal's replies arrive.
 */
function mediaPage(page, cell) {
  const key = `${page.name}|${String(cell)}`;
  if (!runs.has(key)) {
    const ready = cell ? CELLS_PAINTED : CONTENT_UPLOAD;
    const run = runInPty([appNode() ?? "node", SHOWCASE_MAIN, page.slug, "--dark"], {
      cols: STANDARD.columns,
      rows: STANDARD.rows,
      term: cell ? "xterm-256color" : "xterm-kitty",
      env: cell ? { SYTUI_RENDERER: "cell", COLORTERM: "truecolor" } : { COLORTERM: "truecolor" },
      steps: [afterDrawn({ send: "\u0003" }, ready, SETTLED_QUIET_SECONDS)],
      timeoutSeconds: 90,
      gapMs: 50,
    });
    assert.equal(run.exit, 0, "Ctrl-C exits cleanly");
    const drawn = run.transcript.subarray(0, run.stepOffsets.at(-1).offset);
    const screen = renderCells(drawn, STANDARD).map((line) => line.slice(PAGE_COLUMN));
    const mask = renderConcealedMask(drawn, STANDARD).map((line) => line.slice(PAGE_COLUMN));
    const last = screen.findIndex((line) => line.includes(page.source));
    // On the cell route the description is cell text; on the Kitty route it is pixels, so the
    // demo starts under the second run of concealed rows of the page (its title, then its description).
    const first = cell
      ? screen.findIndex((line) => line.includes(page.describes)) + 1
      : descriptionEnd(mask.slice(0, Math.max(last, 0))) + 1;
    // The code block's header row (its language tag and Copy button) is the page's own chrome.
    const demoEnd = last - 1;
    assert.ok(first > 0 && demoEnd > first, `the ${page.name} page is open:\n${screen.join("\n")}`);
    runs.set(key, {
      run,
      screen,
      rows: screen.slice(first, demoEnd),
      concealed: mask.slice(first, demoEnd),
      top: first * STANDARD.cell.height,
      bottom: last * STANDARD.cell.height,
    });
  }
  return runs.get(key);
}

/** Labels are cell text once, or (proportional ones) one surface each over concealed cells. */
function assertLabels(page, demo) {
  if (page.proportional === true) {
    assertLabelsDrawn(page, demo);
    return;
  }
  for (const label of page.labels) {
    assert.equal(
      occurrences(demo.rows, label),
      1,
      `${label} is shown once:\n${demo.rows.join("\n")}`,
    );
  }
  // A concealed cell is text a surface draws: a label would then be pixels the cell route lacks.
  assert.deepEqual(
    demo.concealed.filter((line) => line !== ""),
    [],
    "the demo's text is cell text",
  );
}

/** Every maximal run of concealed cells, as its row and the cells it covers. */
function concealedRuns(mask) {
  return mask.flatMap((line, row) =>
    [...line.matchAll(/#+/gu)].map((run) => ({
      row,
      from: run.index,
      to: run.index + run[0].length,
    })),
  );
}

/**
 * On the Kitty route the words of a page with proportional labels are surface pixels: the cell
 * route (which writes the same labels as cell text) says where each one is, and the Kitty route
 * must conceal exactly those cells, one run per label, and no others.
 */
function assertLabelsDrawn(page, demo) {
  const spans = concealedRuns(demo.concealed);
  assert.equal(
    spans.length,
    page.labels.length,
    `one concealed run per label:\n${demo.concealed.join("\n")}`,
  );
  for (const label of page.labels) {
    const row = demo.cell.rows.findIndex((line) => line.includes(label));
    const from = demo.cell.rows[row].indexOf(label);
    const to = from + label.length;
    const over = spans.filter((span) => span.row === row && span.from < to && from < span.to);
    assert.equal(
      over.length,
      1,
      `${label} is drawn by one surface over its cells (${String(from)}-${String(to)}, row ${String(row)}):\n${demo.concealed.join("\n")}`,
    );
  }
}

const occurrences = (rows, text) => rows.join("\n").split(text).length - 1;
const words = (rows) =>
  new Set(
    rows
      .join(" ")
      .split(/\s+/u)
      .filter((word) => word !== ""),
  );

for (const page of MEDIA_PAGES) {
  void test(
    `${page.name} page: the Kitty route shows the pixels and each label once`,
    { skip },
    () => {
      const demo = { ...mediaPage(page, false), cell: mediaPage(page, true) };
      // A page without labels is a picture: its proof is the fallback check and the pixels.
      assert.ok(page.labels.length > 0 || page.fallback !== undefined);
      assertLabels(page, demo);
      if (page.fallback !== undefined) {
        assert.equal(occurrences(demo.rows, page.fallback), 0, "the cell fallback is not shown");
      }
      page.pixels({ ...demo, image: compose(demo.run, STANDARD) });
    },
  );

  void test(
    `${page.name} page: the cell route shows the fallback and each label once`,
    { skip },
    () => {
      const demo = mediaPage(page, true);
      assert.ok(
        !demo.run.transcript.toString("latin1").includes("\u001b_G"),
        "no Kitty graphics bytes",
      );
      for (const label of [
        ...page.labels,
        ...(page.fallback === undefined ? [] : [page.fallback]),
      ]) {
        assert.equal(
          occurrences(demo.rows, label),
          1,
          `${label} is shown once:\n${demo.rows.join("\n")}`,
        );
      }
      const shown = words(demo.rows);
      assert.deepEqual(
        [...words(mediaPage(page, false).rows)].filter((word) => !shown.has(word)),
        [],
        "the Kitty route shows no text the cell route lacks",
      );
    },
  );
}
