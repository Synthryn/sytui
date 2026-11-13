// A styling choice never crashes an app: `opacity-50` on a Button under the
// default theme, whose canvas is the terminal's own unknown background, shows
// the button unfaded on both the Kitty route and the cell route.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ptyUnavailableReason, runScenario } from "./harness.mjs";
import { decodeRgbaUploads } from "./kitty-model.mjs";
import { renderCells, renderConcealedMask } from "./screen-model.mjs";

const skip = ptyUnavailableReason() ?? false;
const VIEWPORT = Object.freeze({ columns: 100, rows: 30 });
const INK_PIXELS = 20;

/**
 * True when an uploaded surface holds a faded label: two colours, the fill and the glyph ink, each
 * over a visible area and each partly transparent. A surface that conceals the cells and draws
 * nothing, or draws the label at full strength, has no such pair.
 */
function hasFadedInk(transcript) {
  return [...decodeRgbaUploads(transcript).values()].some(({ rgba }) => {
    const translucent = new Map();
    for (let offset = 0; offset < rgba.length; offset += 4) {
      const alpha = rgba[offset + 3];
      if (alpha === 0 || alpha === 255) continue;
      const color = rgba.readUIntBE(offset, 3);
      translucent.set(color, (translucent.get(color) ?? 0) + 1);
    }
    return [...translucent.values()].filter((pixels) => pixels >= INK_PIXELS).length >= 2;
  });
}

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
      if (drawn) assert.ok(hasFadedInk(run.transcript), "the surface draws the label, faded");
      assert.doesNotMatch(
        run.transcript.toString("latin1"),
        /SYTUI_STYLE_UNSUPPORTED_PROPERTY/u,
        "the fallback is a warning, never an error on the terminal",
      );
    },
  );
}
