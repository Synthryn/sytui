// Qualification of the visual-QA gallery (fixtures/gallery-app.mjs): every page of
// the catalogue gallery starts on the Kitty route, draws its title, ends cleanly
// and stays inside the graphics protocol. A page whose component props stop
// validating (or whose surfaces break the Kitty replay) fails here instead of
// being noticed in the next screenshot review.
//
// Requires `npm run build` and the native host build.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  afterDrawn,
  appNode,
  CELLS_PAINTED,
  CONTENT_UPLOAD,
  ptyUnavailableReason,
  runInPty,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { decodeRgbaUploads, replayGraphics } from "./kitty-model.mjs";
import { renderCells } from "./screen-model.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const GALLERY = join(HERE, "fixtures", "gallery-app.mjs");
const skip = ptyUnavailableReason() ?? false;

const COLUMNS = 120;
const ROWS = 40;
const SETTLE_SECONDS = 5;
// Imports and initial layout can outlast the settle time on a loaded machine.
const quit = () =>
  afterDrawn(
    { at: SETTLE_SECONDS, send: "\u0003" },
    `${CONTENT_UPLOAD}|${CELLS_PAINTED}`,
    SETTLED_QUIET_SECONDS,
  );
const PAGE_TITLES = [
  "1 Buttons",
  "2 EmptyState",
  "3 Progress",
  "4 Input",
  "5 Tabs",
  "6 Dialog",
  "7 ConfirmDialog",
  "8 Menu",
  "9 Chart",
  "10 Image",
  "11 Markdown",
  "12 AppShell",
];

// Pixels the gallery's Kitty uploads must carry on the pages that draw rich
// surfaces (gallery theme: surface #1e293b, border #475569, brand #38bdf8).
const PIXELS = {
  9: { what: "chart", colors: { "1e293b": 1000, 475569: 100, "50a0dc": 500 } },
  10: {
    what: "gradient, image and canvas",
    // The horizon image's sky gradient (#1e1b4b to #5b21b6), its sun (#ffedd5) and the
    // canvas stroke (#38bdf8); the gradient makes dozens of distinct row colours.
    colors: { "4338ca": 1000, "5b21b6": 1000, ffedd5: 200, "38bdf8": 200 },
    distinct: 30,
  },
};

/** Opaque RGBA pixel counts by `rrggbb` over every decoded upload. */
function colorCounts(uploads) {
  const counts = new Map();
  for (const { rgba } of uploads.values()) {
    for (let at = 0; at < rgba.length; at += 4) {
      if (rgba[at + 3] === 255) {
        const color = [rgba[at], rgba[at + 1], rgba[at + 2]]
          .map((channel) => channel.toString(16).padStart(2, "0"))
          .join("");
        counts.set(color, (counts.get(color) ?? 0) + 1);
      }
    }
  }
  return counts;
}

for (const [index, title] of PAGE_TITLES.entries()) {
  void test(
    `gallery page ${String(index + 1)} (${title}) renders on the Kitty route`,
    { skip },
    () => {
      const run = runInPty([appNode() ?? "node", GALLERY, "--page", String(index + 1)], {
        cols: COLUMNS,
        rows: ROWS,
        term: "xterm-kitty",
        env: { COLORTERM: "truecolor" },
        steps: [quit()],
        timeoutSeconds: 90,
      });
      assert.equal(run.exit, 0, "the page exits cleanly on Ctrl-C");
      const screen = renderCells(run.transcript, {
        columns: COLUMNS,
        rows: ROWS,
      }).join("\n");
      assert.ok(screen.includes(title), `${title} is drawn`);
      const replay = replayGraphics(
        run.transcript,
        { columns: COLUMNS, rows: ROWS },
        run.frameBoundaries,
      );
      assert.deepEqual(replay.violations, []);
      assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
      const pixels = PIXELS[index + 1];
      if (pixels) {
        const counts = colorCounts(decodeRgbaUploads(run.transcript));
        for (const [color, minimum] of Object.entries(pixels.colors)) {
          assert.ok((counts.get(color) ?? 0) >= minimum, `${pixels.what}: ${color} pixels`);
        }
        assert.ok(counts.size >= (pixels.distinct ?? 0), `${pixels.what}: ${counts.size} colours`);
      }
    },
  );
}

void test("gallery Ctrl-C waits for rendering after slow startup", { skip }, () => {
  const run = runInPty(
    [
      appNode() ?? "node",
      "--input-type=module",
      "--eval",
      `await new Promise(resolve => setTimeout(resolve, ${(SETTLE_SECONDS + 1) * 1000}));
       await import(${JSON.stringify(GALLERY)});`,
    ],
    {
      cols: COLUMNS,
      rows: ROWS,
      term: "xterm-kitty",
      env: { COLORTERM: "truecolor", SYTUI_GALLERY_PAGE: "1" },
      steps: [quit()],
      timeoutSeconds: 90,
    },
  );
  assert.equal(run.timedOut, false);
  assert.equal(run.signal, null);
  assert.equal(run.exit, 0, "the rendered page exits cleanly on Ctrl-C");
  assert.ok(
    renderCells(run.transcript, { columns: COLUMNS, rows: ROWS }).join("\n").includes("1 Buttons"),
  );
});
