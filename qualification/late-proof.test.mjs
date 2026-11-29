// A slow link (SSH) answers the startup probes late. However late, the proof must still move
// the app from the first cell frame to the Kitty route: a proof after the pending window is
// not discarded, and the app never settles on cells for good.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTENT_UPLOAD, ptySkip, runScenarioAsync } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";

const skip = ptySkip();
const VIEWPORT = Object.freeze({ columns: 100, rows: 30 });

for (const delay of [0.2, 1, 3]) {
  void test(
    `a graphics proof answered ${delay} s late still upgrades to graphics`,
    { skip },
    async () => {
      const run = await runScenarioAsync("cards", {
        replyDelaySeconds: delay,
        quitAt: delay + 4,
      });
      const replay = replayGraphics(run.transcript, VIEWPORT, run.frameBoundaries);
      assert.equal(run.exit, 0);
      assert.deepEqual(replay.violations, []);
      assert.ok(replay.contentUploads >= 1, "card surfaces reach the terminal as images");
      assert.ok(
        run.transcript.toString("latin1").search(new RegExp(CONTENT_UPLOAD, "u")) >= 0,
        "a content upload follows the proof",
      );
      assert.deepEqual(replay.leftoverImages, [], "the proof's own image is freed");
    },
  );
}

void test(
  "Ctrl-C while a placement proof is unanswered leaves no proof image",
  { skip },
  async () => {
    const run = await runScenarioAsync("cards", { noPlacementReply: true, quitAt: 0.5 });
    const replay = replayGraphics(run.transcript, VIEWPORT, run.frameBoundaries);
    assert.equal(run.exit, 0);
    assert.deepEqual(replay.leftoverImages, [], "the proof's own image is freed on exit");
    assert.deepEqual(replay.leftoverPlacements, []);
  },
);
