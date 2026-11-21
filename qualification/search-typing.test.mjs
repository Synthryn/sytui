// Types a filter into the showcase search field while the start-up graphics replies are still
// arriving, presses Enter, and requires the Chart page to open: a terminal reply delivered as
// typed text leaves `_Gi=…;OK` in the field and opens no page.
//
// Each entry of `SYTUI_QUAL_SEARCH_DELAYS` (comma-separated seconds; list more for a manual stress
// run) is one run. With a delay, the first reply after each pause arrives as ESC and the rest that
// much later.
// Requires `pnpm run build && pnpm --dir showcase run build`.
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import {
  afterDrawn,
  appNode,
  CONTENT_UPLOAD,
  runInPty,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { renderCells } from "./screen-model.mjs";
import { compose, SHOWCASE_MAIN, skip, STANDARD } from "./showcase-frame.mjs";

const delays = (process.env.SYTUI_QUAL_SEARCH_DELAYS ?? "0,0,0.05").split(",").map(Number);
// The sidebar column (NAV_WIDTH 28ch) below the header rows; far more entries than a filter leaves.
const MIN_SIDEBAR_ENTRIES = 10;
const NAV = { columns: 28, firstRow: 3 };

/** Lines of light text (separate bands of rows with bright pixels) in the sidebar column. */
function textLines(image) {
  const { cell } = STANDARD;
  let lines = 0;
  let inLine = false;
  for (let y = NAV.firstRow * cell.height; y < image.height; y += 1) {
    let bright = false;
    for (let x = 0; x < NAV.columns * cell.width && !bright; x += 1) {
      const at = (y * image.width + x) * 4;
      bright = Math.min(image.rgba[at], image.rgba[at + 1], image.rgba[at + 2]) > 150;
    }
    if (bright && !inLine) lines += 1;
    inLine = bright;
  }
  return lines;
}

const size = { columns: STANDARD.columns, rows: STANDARD.rows };

delays.forEach((replyTailDelaySeconds, index) => {
  void test(
    `run ${String(index + 1)}: typing while graphics replies arrive ${
      replyTailDelaySeconds === 0
        ? "whole"
        : `split, the tail ${String(replyTailDelaySeconds)} s late`
    } filters and opens the page`,
    { skip },
    () => {
      const result = runInPty([appNode() ?? "node", SHOWCASE_MAIN], {
        cols: size.columns,
        rows: size.rows,
        cellPixelWidth: STANDARD.cell.width,
        cellPixelHeight: STANDARD.cell.height,
        term: "xterm-kitty",
        env: { COLORTERM: "truecolor" },
        replyTailDelaySeconds,
        steps: [
          // No quiet time: the keys go in as soon as the first content upload was seen.
          afterDrawn({ send: "chart" }, CONTENT_UPLOAD, 0),
          afterDrawn({ send: "\r" }, CONTENT_UPLOAD, 0),
          afterDrawn({ send: "\u0003" }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
        ],
        timeoutSeconds: 90,
        gapMs: 50,
      });
      const rows = renderCells(
        result.transcript.subarray(0, result.stepOffsets.at(-1).offset),
        size,
      );
      const screen = rows.join("\n");
      assert.equal(result.exit, 0, "Ctrl-C exits cleanly");
      assert.equal(
        rows.find((row) => /_G|;OK/u.test(row)),
        undefined,
        `no graphics reply is typed into the screen:\n${screen}`,
      );
      // The page title and the search field are sans pixels with no words in the cell screen; the
      // Chart page's `font-mono` code sample is its cell text. A reply typed into the query
      // would have filtered every page away, so this sample is on screen only if the typed
      // query was exactly "chart".
      assert.ok(
        rows.some((row) => row.includes("const point = (label")),
        `the Chart page opened:\n${screen}`,
      );
      // The sidebar's entry names are sans pixels, so no cell carries them. Typed "chart" it lists
      // one entry; once the query was cleared again after Enter it lists the whole directory,
      // one line of light text per entry.
      const sidebar = textLines(compose(result, STANDARD, result.stepOffsets.at(-1).offset));
      assert.ok(
        sidebar >= MIN_SIDEBAR_ENTRIES,
        `the search field is empty again (the sidebar lists ${String(sidebar)} lines):\n${screen}`,
      );
    },
  );
});
