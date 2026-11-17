// Pixel visual regression of showcase pages on the Kitty route. Each page opens under the
// PTY harness and the screen it left is composed into one image: every cell's background colour,
// then the placements still on screen in stacking order (crop, pixel offset and scaling applied).
// Glyphs are not drawn; the cell text of the same screen is checked separately by the other suites.
// The image is compared with a PNG golden a person can open. After an intended visual change run
// with `SYTUI_QUAL_UPDATE=1`, look at the PNGs, and commit them.
//
// Requires `npm run build` (the showcase dist) and the native host build.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { renderCells } from "./screen-model.mjs";
import {
  assertGolden,
  compose,
  GOLDEN_DIRECTORY,
  openShowcase,
  skip,
  STANDARD,
} from "./showcase-frame.mjs";

// A large window with large cells (169x54 at 17x37 px).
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
    after: [WHEEL_DOWN.repeat(4)],
    shows: "Sortable, with a row action",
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

const nameOf = (page) => (page.variant === undefined ? page.slug : `${page.slug}-${page.variant}`);

for (const page of PAGES) {
  const size = `${String(page.screen.columns)}x${String(page.screen.rows)}`;
  void test(
    `the ${nameOf(page)} page keeps its pixels on the Kitty route at ${size}`,
    { skip },
    () => {
      const run = openShowcase(page.screen, [], [page.filter, "\r", ...(page.after ?? [])]);
      const drawn = run.transcript.subarray(0, run.stepOffsets.at(-1).offset);
      assert.ok(
        renderCells(drawn, page.screen).some((line) => line.includes(page.shows)),
        `the ${nameOf(page)} page is open`,
      );
      assertGolden(
        join(GOLDEN_DIRECTORY, `showcase-${nameOf(page)}-${size}.png`),
        nameOf(page),
        compose(run, page.screen),
      );
    },
  );
}
