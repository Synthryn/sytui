// A style value never kills an app: `shadow-2xl` (past the raster blur cap) and `opacity` over a
// subtree of text, an image, a gradient and a canvas exit through the harness Ctrl-C on both routes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ptySkip, runScenario } from "./harness.mjs";
import { decodeRgbaUploads } from "./kitty-model.mjs";

const skip = ptySkip();
const CRASH = /SYTUI_[A-Z_]*(?:ERROR|UNSUPPORTED|LIMIT)|exceeds maximum|panicked/u;

for (const scenario of ["shadow-2xl", "opacity-subtree"]) {
  for (const [route, term] of [
    ["Kitty", "xterm-kitty"],
    ["cell", "xterm-256color"],
  ]) {
    void test(`${scenario} does not crash the app on the ${route} route`, { skip }, () => {
      const run = runScenario(scenario, { term });
      assert.equal(run.exit, 0, "the app exits through the harness Ctrl-C, not through a crash");
      assert.doesNotMatch(run.transcript.toString("latin1"), CRASH);
      if (route === "Kitty") {
        assert.ok(decodeRgbaUploads(run.transcript).size > 0, "the styled subtree is still drawn");
      }
    });
  }
}
