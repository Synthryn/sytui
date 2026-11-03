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
import { appNode, ptyUnavailableReason, runInPty } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { renderCells } from "./screen-model.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const GALLERY = join(HERE, "fixtures", "gallery-app.mjs");
const skip = ptyUnavailableReason() ?? false;

const COLUMNS = 120;
const ROWS = 40;
const SETTLE_SECONDS = 5;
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
        steps: [{ at: SETTLE_SECONDS, send: "\u0003" }],
        timeoutSeconds: SETTLE_SECONDS + 15,
      });
      assert.equal(run.exit, 0, "the page exits cleanly on Ctrl-C");
      const screen = renderCells(run.transcript, { columns: COLUMNS, rows: ROWS }).join("\n");
      assert.ok(screen.includes(title), `${title} is drawn`);
      const replay = replayGraphics(
        run.transcript,
        { columns: COLUMNS, rows: ROWS },
        run.frameBoundaries,
      );
      assert.deepEqual(replay.violations, []);
      assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
    },
  );
}
