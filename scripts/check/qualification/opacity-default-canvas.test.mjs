// A styling choice never crashes an app: `opacity-50` on a Button under the
// default theme, whose canvas is the terminal's own unknown background, shows
// the button unfaded on both the Kitty route and the cell route.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ptyUnavailableReason, runScenario } from "./harness.mjs";
import { renderCells, renderConcealedMask } from "./screen-model.mjs";

const skip = ptyUnavailableReason() ?? false;
const VIEWPORT = Object.freeze({ columns: 100, rows: 30 });

for (const [route, term] of [
  ["Kitty", "xterm-kitty"],
  ["cell", "xterm-256color"],
]) {
  void test(
    `an opacity-50 Button on the default canvas renders on the ${route} route`,
    { skip },
    () => {
      const run = runScenario("buttons-default-canvas", { term });
      assert.equal(run.exit, 0, "the app exits through the harness Ctrl-C, not through a crash");
      const screen = renderCells(run.transcript, VIEWPORT).join("\n");
      assert.match(screen, /Plain/u);
      // A label a surface draws is five concealed blank cells, not cell text.
      const drawn = renderConcealedMask(run.transcript, VIEWPORT).some((row) =>
        row.split(/ +/u).includes("#####"),
      );
      assert.ok(/Faded/u.test(screen) || drawn, "the faded button's label is on the screen");
      assert.doesNotMatch(
        run.transcript.toString("latin1"),
        /SYTUI_STYLE_UNSUPPORTED_PROPERTY/u,
        "the fallback is a warning, never an error on the terminal",
      );
    },
  );
}
