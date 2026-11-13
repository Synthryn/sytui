import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { appNode, ptyUnavailableReason, runInPty } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { renderStyledCells } from "./screen-model.mjs";

const APP = fileURLToPath(new URL("./fixtures/overlay-occlusion-app.mjs", import.meta.url));
const viewport = { columns: 80, rows: 24 };
const skip = ptyUnavailableReason() ?? false;

for (const cell of [false, true]) {
  void test(
    `an opaque dialog hides page glyphs on the ${cell ? "cell" : "Kitty"} route`,
    { skip },
    () => {
      const run = runInPty([appNode() ?? "node", APP], {
        cols: viewport.columns,
        rows: viewport.rows,
        env: cell ? { SYTUI_RENDERER: "cell" } : {},
        steps: [{ at: 4, send: "\u0003" }],
      });
      assert.equal(run.exit, 0);
      const graphics = replayGraphics(run.transcript, viewport, run.frameBoundaries);
      assert.deepEqual(graphics.violations, []);
      assert.equal(graphics.contentUploads > 0, !cell, "the requested renderer was exercised");
      const screen = renderStyledCells(run.transcript, viewport);
      const top = screen.rows.findIndex((row) => row.includes("DIALOG"));
      assert.ok(top >= 0, "the dialog was rendered");
      const left = screen.rows[top].indexOf("DIALOG");
      assert.ok(
        screen.rows.some((row) => row.includes("XXXXXXXXXX")),
        "outside text remains",
      );
      for (let row = top - 1; row <= top + 2; row += 1) {
        const inside = screen.rows[row].padEnd(viewport.columns).slice(left - 1, left + 7);
        assert.doesNotMatch(inside, /X/u, `row ${String(row)} shows no page glyph in the dialog`);
      }
      // Either plane may fill the dialog; what matters is that it is filled, not see-through.
      const fill = screen.backgrounds[top][left + 2];
      assert.equal(cell && fill === null, false, "the cell route paints the dialog background");
    },
  );
}
