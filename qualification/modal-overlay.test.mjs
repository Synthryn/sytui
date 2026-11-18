// A modal opened from the built showcase (`dialog` and `sheet` pages, Tab x3 then Enter) on both
// routes: the page behind is dimmed by a scrim, the dialog is centred in the viewport and its
// description is separated from the footer button, and the page's own images stay their own
// images instead of being re-drawn into one surface that spans the screen.
//
// Requires `npm run build` (the showcase's dist) and the native host build.
import assert from "node:assert/strict";
import { test } from "node:test";
import { afterDrawn, appNode, CELLS_PAINTED, runInPty, SETTLED_QUIET_SECONDS } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { renderStyledCells } from "./screen-model.mjs";
import { openShowcase, SHOWCASE_MAIN, skip, STANDARD } from "./showcase-frame.mjs";

const OPEN = ["\t", "\t", "\t", "\r"];
const VIEWPORT = { columns: STANDARD.columns, rows: STANDARD.rows };

function placements(run) {
  const end = run.stepOffsets.at(-1).offset;
  return replayGraphics(
    run.transcript.subarray(0, end),
    VIEWPORT,
    run.frameBoundaries.filter((boundary) => boundary < end),
  ).livePlacements;
}

function cellRun(page, sends) {
  const run = runInPty([appNode() ?? "node", SHOWCASE_MAIN, page, "--cell"], {
    cols: STANDARD.columns,
    rows: STANDARD.rows,
    term: "xterm-256color",
    env: { SYTUI_RENDERER: "cell", COLORTERM: "truecolor" },
    steps: [...sends, "\u0003"].map((send) =>
      afterDrawn({ send }, CELLS_PAINTED, SETTLED_QUIET_SECONDS),
    ),
    timeoutSeconds: 90,
    gapMs: 50,
  });
  assert.equal(run.exit, 0, "Ctrl-C exits cleanly");
  return renderStyledCells(run.transcript.subarray(0, run.stepOffsets.at(-1).offset), VIEWPORT);
}

const same = (a, b) => a.row === b.row && a.col === b.col && a.c === b.c && a.r === b.r;

function locate(rows, needle) {
  const row = rows.findIndex((line) => line.includes(needle));
  assert.ok(row >= 0, `${needle} is on screen`);
  return { row, col: rows[row].indexOf(needle) };
}

for (const page of ["dialog", "sheet"]) {
  void test(
    `a ${page} dims the page and leaves its images whole on the Kitty route`,
    { skip },
    () => {
      const closed = placements(openShowcase(STANDARD, [page], []));
      const open = placements(openShowcase(STANDARD, [page], OPEN));
      assert.equal(
        closed.filter((placement) => placement.c === VIEWPORT.columns).length,
        0,
        "no image spans the page before the modal opens",
      );
      const strips = open.filter((placement) => placement.c === VIEWPORT.columns);
      assert.equal(
        strips.reduce((rows, placement) => rows + placement.r, 0),
        VIEWPORT.rows,
        "the scrim covers every row of the viewport",
      );
      for (const image of closed.filter((placement) => placement.c * placement.r > 6)) {
        assert.ok(
          open.some((placement) => same(placement, image)),
          `the page image at row ${String(image.row)}, column ${String(image.col)} stays its own image`,
        );
      }
    },
  );
}

void test("a dialog is centred in the viewport on the Kitty route", { skip }, () => {
  const open = placements(openShowcase(STANDARD, ["dialog"], OPEN));
  const scrim = Math.max(
    ...open.filter((placement) => placement.c === VIEWPORT.columns).map((placement) => placement.z),
  );
  const surface = open
    .filter((placement) => placement.z > scrim && placement.c > 3)
    .toSorted((a, b) => a.z - b.z)[0];
  assert.ok(surface !== undefined, "the dialog surface is placed above the scrim");
  const column = surface.col - 1 + surface.c / 2;
  const row = surface.row - 1 + surface.r / 2;
  assert.ok(Math.abs(column - VIEWPORT.columns / 2) <= 1.5, `column centre ${String(column)}`);
  assert.ok(Math.abs(row - VIEWPORT.rows / 2) <= 1.5, `row centre ${String(row)}`);
});

void test("a dialog on the cell route is centred, dimmed and spaced", { skip }, () => {
  const closed = cellRun("dialog", []);
  const open = cellRun("dialog", OPEN);
  const text = locate(open.rows, "Unsaved changes will be lost.");
  const button = locate(open.rows, "Keep editing");
  assert.ok(button.row - text.row >= 2, "a blank row separates the description from the button");
  const title = locate(open.rows, "Discard draft");
  const middle = (title.row + button.row) / 2;
  assert.ok(Math.abs(middle - VIEWPORT.rows / 2) <= 2.5, `row centre ${String(middle)}`);
  assert.ok(Math.abs(text.col + 14 - VIEWPORT.columns / 2) <= 3, `column ${String(text.col)}`);
  const page = { row: 10, col: 5 };
  assert.notEqual(
    open.backgrounds[page.row][page.col],
    closed.backgrounds[page.row][page.col],
    "the page behind the dialog is dimmed",
  );
});
