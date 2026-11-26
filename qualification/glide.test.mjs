// A flat box that moves on the Kitty route: the default `SelectionIndicator` (`absolute inset-0
// bg-primary`, square corners) and the `SharedElement` of the SharedElementTransition demo are cells
// at rest and an image placement while they glide. Each page of the built showcase is opened under
// the PTY harness, one click starts a move, and every frame from the click on is composed the way
// `showcase-frame.mjs` composes screens. The element is the primary colour in the rows
// it moves in: where an opaque image pixel covers the screen a placement shows it, elsewhere the
// cell backgrounds do.
//
// How many glide frames a run draws depends on the machine (the tab switch spends about half of
// the indicator's 200 ms in large frames), so the indicator is only required to pass through one
// position between its ends.
//
// Requires `pnpm run build` (the showcase dist) and the native host build.
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderStyledCells } from "./screen-model.mjs";
import { compose, openShowcase, skip, STANDARD } from "./showcase-frame.mjs";

const SYNC_END = "\u001b[?2026l";
// `bg-primary` in the dark theme (#5b5bf0).
const PRIMARY_HEX = "#5b5bf0";
const PRIMARY_RGB = [0x5b, 0x5b, 0xf0];
const { cell } = STANDARD;

/**
 * Where to click on the first screen of the page `slug` (0-based): the labels are sans text, so
 * pixels and not cells, and the demo is found by the primary colour it rests in. `at` takes the
 * first run of primary cells below the page header (rows 0 to 4) and returns the cell to click.
 */
function locate(slug, at) {
  const run = openShowcase(STANDARD, [slug, "--dark"], []);
  const drawn = run.transcript.subarray(0, run.stepOffsets.at(-1).offset);
  const { backgrounds } = renderStyledCells(drawn, STANDARD);
  const row = backgrounds.findIndex(
    (cells, index) => index > 4 && cells.some((background) => background === PRIMARY_HEX),
  );
  assert.ok(row >= 0, `the ${slug} page rests in the primary colour`);
  const left = backgrounds[row].indexOf(PRIMARY_HEX);
  const right = backgrounds[row].lastIndexOf(PRIMARY_HEX);
  return at({ row, left, right });
}

/** A left-button click on the second cell of a label that starts at `at`. */
function click(at) {
  const where = `${String(at.column + 2)};${String(at.row + 1)}`;
  return `\u001b[<0;${where}M\u001b[<0;${where}m`;
}

/**
 * The element after every frame of `run`, from the last frame before its click to the last one
 * before the quit key: `image` is the pixel box of the primary colour that placements show in
 * screen rows `first..last`, `cells` the box of it that cell backgrounds show. Either is null when
 * nothing shows that way.
 */
function trace(run, first, last) {
  const text = run.transcript.toString("latin1");
  const [clicked, quit] = run.stepOffsets.map((step) => step.offset);
  const ends = [];
  for (let at = text.indexOf(SYNC_END); at >= 0; at = text.indexOf(SYNC_END, at + 1)) {
    ends.push(at + SYNC_END.length);
  }
  const before = ends.findLastIndex((end) => end <= clicked);
  assert.ok(before >= 0, "the page is drawn before the click");
  return ends
    .slice(before)
    .filter((end) => end <= quit)
    .map((end) => {
      const screen = compose(run, STANDARD, end);
      const found = { image: null, cells: null };
      for (let y = first * cell.height; y < (last + 1) * cell.height; y += 1) {
        for (let x = 0; x < screen.width; x += 1) {
          const at = (y * screen.width + x) * 4;
          if (PRIMARY_RGB.some((part, channel) => screen.rgba[at + channel] !== part)) continue;
          const kind = screen.placed[at / 4] === 1 ? "image" : "cells";
          const box = (found[kind] ??= { left: x, top: y, right: x, bottom: y });
          box.left = Math.min(box.left, x);
          box.right = Math.max(box.right, x + 1);
          box.bottom = Math.max(box.bottom, y + 1);
        }
      }
      return found;
    });
}

const describe = (box) =>
  box === null
    ? "-"
    : `${String(box.left)},${String(box.top)} ${String(box.right - box.left)}x${String(box.bottom - box.top)}`;
/** One line per run for the test report: what each frame showed. */
const summary = (path) =>
  path
    .map(
      (frame, at) => `${String(at)}:image ${describe(frame.image)} cells ${describe(frame.cells)}`,
    )
    .join(" | ");

const runs = new Map();
/** The frames of one move on the page `slug`: a click where `target` says, the element in the rows `offset` below it. */
function move(slug, target, offset) {
  if (!runs.has(slug)) {
    const at = locate(slug, target);
    const run = openShowcase(STANDARD, [slug, "--dark"], [click(at)]);
    runs.set(slug, trace(run, at.row + offset[0], at.row + offset[1]));
  }
  return runs.get(slug);
}

/**
 * The element is cells at rest, an image placement that only moves forward along `axis` while it
 * glides (from where it was, through at least `least` positions between its ends), and cells again
 * at the new place once the placement is gone.
 */
function assertGlide(path, axis, least) {
  const shown = summary(path);
  const rest = path[0];
  const settled = path.at(-1);
  assert.ok(rest.cells !== null && rest.image === null, `before the move it is cells: ${shown}`);
  assert.ok(
    settled.cells !== null && settled.image === null,
    `after the move the placement is gone and the cells show the element: ${shown}`,
  );
  const from = rest.cells[axis];
  const to = settled.cells[axis];
  assert.ok(to > from, `the element moved: ${shown}`);
  const start = path.findIndex((frame) => frame.image !== null);
  assert.ok(start > 0, `the element is an image placement during the move: ${shown}`);
  for (const frame of path.slice(1, start)) {
    assert.notEqual(
      frame.cells?.[axis],
      to,
      `no frame draws the element as cells at the destination before the glide: ${shown}`,
    );
  }
  const places = path.flatMap((frame) => (frame.image === null ? [] : [frame.image[axis]]));
  assert.equal(places[0], from, `the glide starts where the element was: ${shown}`);
  for (let at = 1; at < places.length; at += 1) {
    assert.ok(places[at] >= places[at - 1], `the element never moves backwards: ${shown}`);
  }
  assert.ok(places.at(-1) <= to, `the glide ends at the new place: ${shown}`);
  const between = new Set(places.filter((place) => place > from && place < to));
  assert.ok(
    between.size >= least,
    `the glide passes through ${String(least)} or more positions between its ends: ${shown}`,
  );
}

/** From its first placement to its last, every frame shows the element as a placement only. */
function assertNoJump(path) {
  const placed = path.map((frame) => frame.image !== null);
  const during = path.slice(placed.indexOf(true), placed.lastIndexOf(true) + 1);
  assert.ok(
    during.every((frame) => frame.image !== null && frame.cells === null),
    `no frame of the glide shows the element as cells: ${summary(path)}`,
  );
}

// The element rests under the first tab: the second tab starts right of it, two cells of padding in.
const indicator = () =>
  move("selection-indicator", ({ row, right }) => ({ row, column: right + 2 }), [0, 0]);
// The demo is a three-row primary button, then a rounded tray whose two slots (one row each, a gap
// between) the element swaps between: from the button's middle row, the button's last row, the
// gap, the tray's padding row, then the slots on the 4th and 6th rows below it. The tray is a
// surface under the element, which stays its own cells at rest.
const shared = () =>
  move("shared-element-transition", ({ row, left }) => ({ row: row + 1, column: left }), [4, 6]);

void test("the default SelectionIndicator glides to the selected tab", { skip }, (t) => {
  t.diagnostic(summary(indicator()));
  assertGlide(indicator(), "left", 1);
});

void test("the SharedElement of the transition demo glides to its new row", { skip }, (t) => {
  t.diagnostic(summary(shared()));
  assertGlide(shared(), "top", 3);
});

void test("a gliding SharedElement is never drawn as cells on the way", { skip }, () => {
  assertNoJump(shared());
});

void test("a gliding SelectionIndicator is never drawn as cells on the way", { skip }, () => {
  assertNoJump(indicator());
});
