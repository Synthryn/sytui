// WezTerm answers Kitty `a=q` capability queries (and DA1, window and cell size) but never
// replies to an `a=p` placement of a stored image: no OK and no error. Observed on WezTerm
// 20240203-110809-5046fc22 over its own SSH client (receipts/wezterm-*-windows-x64-*.json).
// A reply-less placement proves neither z-order nor text coexistence, so the host must keep
// card surfaces on cells.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cardsCellProblems } from "./cards-cells.mjs";
import { ptySkip, runScenario } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { renderCells } from "./screen-model.mjs";

const skip = ptySkip();
const VIEWPORT = Object.freeze({ columns: 100, rows: 30 });

void test(
  "a terminal that answers capability queries but not placement proofs gets cards as cells",
  { skip },
  () => {
    // Quit after the unanswered proof chain (three 1.5 s stages) has freed its image: an exit during
    // a stage leaves the 1x1 proof image, which the earlier first frame no longer hides.
    const run = runScenario("cards", {
      term: "xterm-256color",
      noPlacementReply: true,
      quitAt: 8,
    });
    const replay = replayGraphics(run.transcript, VIEWPORT, run.frameBoundaries);
    assert.equal(run.exit, 0);
    assert.equal(
      replay.contentUploads,
      0,
      "no card surface may be uploaded without a placement proof",
    );
    assert.deepEqual(replay.violations, []);
    assert.deepEqual(replay.leftoverImages, [], "the proof's own image is freed");
    assert.deepEqual(replay.leftoverPlacements, []);
    assert.deepEqual(cardsCellProblems(renderCells(run.transcript, VIEWPORT), VIEWPORT), []);
  },
);
