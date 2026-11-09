// Qualification of the examples/sytui-showcase docs-style pages: the built
// example runs under the same PTY harness as the scenario fixture, once as a
// Kitty-class terminal and once forced to the cell route, for every sidebar page
// (clicked through SGR mouse reports, like a user). Per page:
//   - the Kitty route uploads clean graphics (protocol replay, surfaces below text,
//     every image retired at exit) and carries the theme colours in its pixels;
//   - both routes keep the page's text anchors on the same cells;
//   - the forced cell route sends no graphics bytes and matches a per-page golden.
// Gradient, image and chart pixels are checked on gallery pages 9 and 10
// (gallery.test.mjs), which are the pages that draw them.
//
// Requires `npm run build` (the example's dist) and the native host build.
// Refresh the goldens with SYTUI_QUAL_UPDATE=1 and review the diff.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SHOWCASE_MAIN = join(REPOSITORY_ROOT, "examples", "sytui-showcase", "dist", "main.js");
const golden = (page, columns) =>
  join(HERE, "fixtures", "golden", `showcase-${page}-cell-${columns}x${ROWS}.txt`);
const skip =
  ptyUnavailableReason() ??
  (existsSync(SHOWCASE_MAIN) ? false : "build examples/sytui-showcase first (npm run build)");

const ROWS = 40;
const ALT_SCREEN_EXIT = "\u001b[?1049l";
const READY_LIMIT_SECONDS = 90;

// Sidebar rows (1-based) of each page at 120 columns; the dashboard is the start page.
const SIDEBAR_ROW = {
  actions: 10,
  forms: 13,
  data: 16,
  code: 19,
  feedback: 22,
  navigation: 25,
  customize: 30,
};

// Theme tokens of examples/sytui-showcase/src/themes.ts that each page's Kitty
// uploads carry (surface, selection, brand, border, raised, tones, focus ...).
const CORE = ["#16161a", "#2a2a4a", "#2e2e37"];
const BASE = [...CORE, "#e8603c", "#1e1e24"];
const PAGES = [
  {
    page: "dashboard",
    columns: [120, 80],
    anchors: ["YOU", "SYPI", "Drafts are kept per profile"],
    colors: BASE,
  },
  {
    page: "actions",
    anchors: ["Button", "Toggle", "Badge and chip", "Kbd"],
    colors: [...CORE, "#1e1e24", "#e8603c", "#f0566f"],
  },
  {
    page: "forms",
    anchors: ["Input", "Select", "Stepper and swatches", "RadioCard"],
    colors: [...BASE, "#8b7cf6", "#34d399", "#38bdf8", "#f0566f"],
  },
  {
    page: "data",
    anchors: ["Tabs", "Table", "Progress", "Card"],
    colors: BASE,
  },
  { page: "code", anchors: ["CodeBlock", "Diff"], colors: CORE },
  {
    page: "feedback",
    anchors: ["Alert", "Overlays", "Heads up"],
    colors: [...CORE, "#e8603c", "#34d399", "#f5a524", "#f0566f"],
  },
  {
    page: "navigation",
    anchors: ["NavList", "Steps", "SearchField", "StatusLine", "ActionBar", "GlyphIcon"],
    colors: [...CORE, "#e8603c", "#8b7cf6"],
  },
  {
    page: "customize",
    anchors: ["className", "Recipes and parts", "From primitives"],
    colors: [...BASE, "#8b7cf6", "#ffffff", "#8b8b97"],
  },
];

const runs = new Map();
function showcase(page, columns, cell) {
  const key = `${page}:${columns}:${cell}`;
  if (!runs.has(key)) {
    const ready = cell ? CELLS_PAINTED : CONTENT_UPLOAD;
    const row = SIDEBAR_ROW[page];
    const steps = [];
    if (row) {
      steps.push(
        afterDrawn(
          { send: `\u001b[<0;6;${row}M\u001b[<0;6;${row}m` },
          ready,
          SETTLED_QUIET_SECONDS,
        ),
      );
    }
    steps.push(afterDrawn({ send: "\u0003" }, ready, SETTLED_QUIET_SECONDS));
    runs.set(
      key,
      runInPty([appNode() ?? "node", SHOWCASE_MAIN], {
        cols: columns,
        rows: ROWS,
        term: cell ? "xterm-256color" : "xterm-kitty",
        env: cell ? { SYTUI_RENDERER: "cell", COLORTERM: "truecolor" } : { COLORTERM: "truecolor" },
        steps,
        timeoutSeconds: READY_LIMIT_SECONDS,
        gapMs: 50,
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

/** Uploads the page itself sent: everything after its sidebar click. */
function pageUploads(run) {
  const click = run.stepOffsets.length > 1 ? run.stepOffsets[0].offset : 0;
  return decodeRgbaUploads(run.transcript.subarray(click));
}

/**
 * The surfaces resident when the page was last drawn, before the quit key: what the
 * page uploaded after its sidebar click plus the ones it retained across the click
 * (a retained card, the selected row), which are not uploaded again. Images the click
 * deleted are not resident, so a page that stops painting its own colours still fails.
 */
function residentUploads(run, columns) {
  const quit = run.stepOffsets.at(-1).offset;
  const replay = replayGraphics(
    run.transcript.subarray(0, quit),
    viewport(columns),
    run.frameBoundaries.filter((boundary) => boundary < quit),
  );
  const resident = new Set(replay.leftoverImages);
  return new Map([...decodeRgbaUploads(run.transcript)].filter(([id]) => resident.has(id)));
}

function countColor(uploads, hex) {
  const target = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  let count = 0;
  for (const { rgba } of uploads.values()) {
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

for (const { page, columns: widths = [120], anchors, colors } of PAGES) {
  for (const columns of widths) {
    const name = `showcase ${page} at ${columns} columns`;

    void test(`${name}: Kitty route uploads clean graphics`, { skip }, () => {
      const run = showcase(page, columns, false);
      assert.equal(run.exit, 0);
      const replay = replayGraphics(run.transcript, viewport(columns), run.frameBoundaries);
      assert.deepEqual(replay.violations, []);
      assert.deepEqual(replay.unmodelled, []);
      assert.deepEqual(
        [replay.leftoverImages, replay.leftoverPlacements],
        [[], []],
        "exit retires every image",
      );
      assert.ok(run.transcript.toString("latin1").endsWith(ALT_SCREEN_EXIT));
      const surfaces = replay.placementHistory.filter((spec) => spec.content);
      for (const spec of surfaces) {
        assert.ok(spec.z < 0, `surface ${spec.id} sits below text (z=${spec.z})`);
        assert.ok(spec.row + spec.r - 1 <= ROWS && spec.col + spec.c - 1 <= columns);
      }
      // A page that fell back to cells uploads nothing of its own.
      assert.ok(pageUploads(run).size >= 2, `the page uploaded its surfaces (${surfaces.length})`);
    });

    void test(`${name}: pixels carry the theme colours`, { skip }, () => {
      const uploads = residentUploads(showcase(page, columns, false), columns);
      for (const color of colors) {
        assert.ok(countColor(uploads, color) > 50, `${color} is in the uploaded pixels`);
      }
    });

    void test(`${name}: routes keep identical structure`, { skip }, () => {
      const kitty = renderCells(showcase(page, columns, false).transcript, viewport(columns));
      const cell = renderCells(showcase(page, columns, true).transcript, viewport(columns));
      for (const anchor of anchors) {
        assert.deepEqual(
          locate(kitty, anchor),
          locate(cell, anchor),
          `${anchor} sits at the same cell on both routes`,
        );
      }
    });

    void test(`${name}: forced cell route matches the golden`, { skip }, () => {
      const run = showcase(page, columns, true);
      assert.equal(run.exit, 0);
      assert.equal(
        replayGraphics(run.transcript, viewport(columns), run.frameBoundaries).commands.length,
        0,
        "SYTUI_RENDERER=cell sends no graphics bytes",
      );
      const rows = `${renderCells(run.transcript, viewport(columns)).join("\n")}\n`;
      if (process.env.SYTUI_QUAL_UPDATE === "1") {
        writeFileSync(golden(page, columns), rows);
      }
      assert.equal(rows, readFileSync(golden(page, columns), "utf8"));
      for (const anchor of anchors) {
        assert.ok(rows.includes(anchor), `${anchor} is readable on the cell route`);
      }
    });
  }
}
