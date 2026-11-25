// A modal opened from the built showcase (`dialog` and `sheet` pages, Tab x3 then Enter) on both
// routes: the page behind is dimmed by a scrim, the dialog is centred in the viewport and its
// description is separated from the footer button, and the page's own images stay their own
// images instead of being re-drawn into one surface that spans the screen. On the Kitty route the
// scrim is one image over everything behind it: no page image rises above it, the cell
// backgrounds stay undimmed under it (it dims them once), and the page's cell text (`font-mono`) stays in the cells
// with its colour dimmed by the scrim's alpha, as glyphs sit above every image.
//
// Requires `pnpm run build` (the showcase's dist) and the native host build.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  afterDrawn,
  appNode,
  CELLS_PAINTED,
  runInPtyAsync,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { renderStyledCells } from "./screen-model.mjs";
import { openShowcaseAsync, SHOWCASE_MAIN, skip, STANDARD } from "./showcase-frame.mjs";

const FOCUS = ["\t", "\t", "\t"];
const OPEN = [...FOCUS, "\r"];
// Opening a modal moves the focus off the trigger and the search field: the trigger's focus ring
// and body and the field's one-row sans text redraw. Every other page image stays.
const REDRAWN_BY_FOCUS = 3;
const VIEWPORT = { columns: STANDARD.columns, rows: STANDARD.rows };
const SAMPLE = "const Demo";
// The modal scrim is `bg-black/80`: page text under it keeps a fifth of its colour.
const SCRIM_ALPHA = 0.8;

function placements(run) {
  const end = run.stepOffsets.at(-1).offset;
  return replayGraphics(
    run.transcript.subarray(0, end),
    VIEWPORT,
    run.frameBoundaries.filter((boundary) => boundary < end),
  ).livePlacements;
}

// Several tests read the same page in the same state: each distinct run happens once, and the
// suite below runs a few tests at once.
const runs = new Map();
function once(key, start) {
  if (!runs.has(key)) runs.set(key, start());
  return runs.get(key);
}

const openShowcase = (page, sends) =>
  once(`kitty|${page}|${sends.join("")}`, () => openShowcaseAsync(STANDARD, [page], sends));

const cellRun = (page, sends) =>
  once(`cell|${page}|${sends.join("")}`, async () => screenOf(await cellPty(page, sends)));

async function cellPty(page, sends) {
  const run = await runInPtyAsync([appNode() ?? "node", SHOWCASE_MAIN, page, "--cell"], {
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
  return run;
}

function screenOf(run) {
  return renderStyledCells(run.transcript.subarray(0, run.stepOffsets.at(-1).offset), VIEWPORT);
}

const channels = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

const same = (a, b) => a.row === b.row && a.col === b.col && a.c === b.c && a.r === b.r;

function locate(rows, needle) {
  const row = rows.findIndex((line) => line.includes(needle));
  assert.ok(row >= 0, `${needle} is on screen`);
  return { row, col: rows[row].indexOf(needle) };
}

void describe("modal overlays", { concurrency: 3 }, () => {
  for (const page of ["dialog", "sheet"]) {
    void test(
      `a ${page} dims the page and leaves its images whole on the Kitty route`,
      { skip },
      async () => {
        const closed = placements(await openShowcase(page, FOCUS));
        const open = placements(await openShowcase(page, OPEN));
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
        // Tab scrolls the sidebar to the focused item, so the page to compare with is the one
        // that took the same keys without Enter.
        const lost = closed.filter(
          (placement) =>
            placement.c * placement.r > 6 && !open.some((other) => same(other, placement)),
        );
        assert.ok(
          lost.length <= REDRAWN_BY_FOCUS,
          `the page images stay their own images, but ${String(lost.length)} did not: ${JSON.stringify(lost.map(({ row, col, c, r }) => ({ row, col, c, r })))}`,
        );
      },
    );
  }

  for (const page of ["dialog", "sheet"]) {
    void test(
      `a ${page} leaves no page image above its scrim on the Kitty route`,
      { skip },
      async () => {
        const open = placements(await openShowcase(page, OPEN));
        const scrim = Math.max(
          ...open
            .filter((placement) => placement.c === VIEWPORT.columns)
            .map((placement) => placement.z),
        );
        const above = open.filter((placement) => placement.z > scrim).toSorted((a, b) => a.z - b.z);
        const surface = above.shift();
        assert.ok(surface !== undefined, "the modal surface is placed above the scrim");
        assert.ok(above.length > 0, "the modal's own images are placed above its surface");
        for (const placement of above) {
          assert.ok(
            placement.col >= surface.col &&
              placement.row >= surface.row &&
              placement.col + placement.c <= surface.col + surface.c &&
              placement.row + placement.r <= surface.row + surface.r,
            `the image at row ${String(placement.row)}, column ${String(placement.col)} lies inside the modal surface`,
          );
        }
      },
    );

    void test(
      `a ${page} holds its flat scrim as one band of pixels on the Kitty route`,
      { skip },
      async () => {
        const open = placements(await openShowcase(page, OPEN));
        const strips = open.filter((placement) => placement.c === VIEWPORT.columns);
        assert.ok(strips.length > 2, `the scrim is drawn in bands: ${String(strips.length)}`);
        // A flat fill repeats one image down the screen. Held per band it would take a screen of
        // the terminal's image budget, and the page text it covers would fall back to cells.
        const images = new Set(strips.map((placement) => placement.id));
        assert.ok(
          images.size <= 2,
          `the scrim bands share a full band and a remainder, not ${String(images.size)} images`,
        );
      },
    );

    void test(
      `a ${page} dims the page text through its colour on the Kitty route`,
      { skip },
      async () => {
        const closed = screenOf(await openShowcase(page, []));
        const open = screenOf(await openShowcase(page, OPEN));
        // The code sample is `font-mono`: cell text, the text a scrim can only dim through its colour.
        // (Sans text is pixels below the scrim image, which the "above its scrim" test covers.)
        const { row, col } = locate(closed.rows, SAMPLE);
        assert.equal(open.rows[row].slice(col, col + SAMPLE.length), SAMPLE, "the text stays");
        assert.equal(
          open.backgrounds[row][col],
          closed.backgrounds[row][col],
          "the scrim image dims the background, not the cell",
        );
        const before = channels(closed.foregrounds[row][col]);
        const after = channels(open.foregrounds[row][col]);
        assert.equal(before.length, 3, "the page text has a true colour");
        for (const [at, channel] of before.entries()) {
          assert.ok(
            Math.abs(after[at] - channel * (1 - SCRIM_ALPHA)) <= 1,
            `the glyph keeps ${String(1 - SCRIM_ALPHA)} of its colour: ${String(channel)} -> ${String(after[at])}`,
          );
        }
      },
    );
  }

  void test("a dialog is centred in the viewport on the Kitty route", { skip }, async () => {
    const open = placements(await openShowcase("dialog", OPEN));
    const scrim = Math.max(
      ...open
        .filter((placement) => placement.c === VIEWPORT.columns)
        .map((placement) => placement.z),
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

  void test("a dialog on the cell route is centred, dimmed and spaced", { skip }, async () => {
    const closed = await cellRun("dialog", []);
    const open = await cellRun("dialog", OPEN);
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
});
