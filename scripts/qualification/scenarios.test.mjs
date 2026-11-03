// Headless Kitty-first qualification: a real sytui app runs under a PTY that
// behaves like a Kitty-class terminal (or one that never answers), and the raw
// output is replayed through the protocol model. Frame boundaries are idle
// gaps between PTY reads because this host does not yet emit mode 2026.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ptyUnavailableReason, runScenario } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { renderCells } from "./screen-model.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const skip = ptyUnavailableReason() ?? false;
const VIEWPORT = Object.freeze({ columns: 100, rows: 30 });
const GOLDEN = join(HERE, "fixtures", "golden", "cards-cell-100x30.txt");
const ALT_SCREEN_EXIT = "\u001b[?1049l";
const MOUSE_OFF = "\u001b[?1002l";

const analyze = (run, viewport = VIEWPORT) =>
  replayGraphics(run.transcript, viewport, run.frameBoundaries);
const text = (run) => run.transcript.toString("latin1");

// Each run takes ~4s of wall time; share one per scenario across assertions.
const runs = new Map();
function scenario(name, options = {}) {
  const key = `${name}:${JSON.stringify(options)}`;
  if (!runs.has(key)) {
    runs.set(key, runScenario(name, options));
  }
  return runs.get(key);
}

void test(
  "startup with graphics proof uploads card surfaces after the first cell frame",
  { skip },
  () => {
    const run = scenario("cards");
    const replay = analyze(run);
    assert.equal(run.exit, 0);
    assert.deepEqual(replay.violations, []);
    assert.deepEqual(replay.unmodelled, []);
    assert.ok(replay.contentUploads >= 1, "rich card surfaces must reach the terminal as images");
    const firstApc = text(run).indexOf("\u001b_G");
    const firstCells = text(run).indexOf("\u001b[2J");
    assert.ok(
      firstCells >= 0 && firstCells < firstApc,
      "cells paint before graphics proof completes",
    );
    assert.deepEqual(replay.negativeProbes.length, 1, "exactly one ENOENT placement probe");
    const cards = replay.placementHistory.filter((spec) => spec.content);
    assert.ok(cards.length >= 1);
    for (const spec of cards) {
      assert.ok(spec.z < 0, `card image ${spec.id} must sit below text (z=${spec.z})`);
      assert.ok(
        spec.row + spec.r - 1 <= VIEWPORT.rows && spec.col + spec.c - 1 <= VIEWPORT.columns,
      );
    }
  },
);

void test(
  "startup without graphics proof stays on the cell route and matches the golden",
  { skip },
  () => {
    const run = runScenario("cards", { silent: true, term: "xterm-256color" });
    const replay = analyze(run);
    assert.equal(run.exit, 0);
    assert.equal(replay.commands.length, 0, "a non-graphics terminal must receive no APC at all");
    const rows = `${renderCells(run.transcript, VIEWPORT).join("\n")}\n`;
    if (process.env.SYTUI_QUAL_UPDATE === "1") {
      writeFileSync(GOLDEN, rows);
    }
    assert.equal(rows, readFileSync(GOLDEN, "utf8"));
  },
);

void test(
  "a Kitty-named terminal that never answers probes ends with no content images",
  { skip },
  () => {
    const run = runScenario("cards", { silent: true });
    const replay = analyze(run);
    assert.equal(run.exit, 0);
    assert.equal(replay.contentUploads, 0);
    assert.deepEqual(replay.leftoverImages, []);
  },
);

void test("resize invalidates graphics laid out for the old geometry", { skip }, () => {
  const run = scenario("cards", { steps: [{ at: 1.8, resize: [70, 20] }] });
  const resizeAt = run.stepOffsets.find((step) => step.at === 1.8).offset;
  const quitAt = run.stepOffsets.find((step) => step.at === 4).offset;
  const before = replayGraphics(
    run.transcript.subarray(0, resizeAt),
    VIEWPORT,
    run.frameBoundaries,
  );
  assert.deepEqual(before.violations, []);
  assert.ok(
    before.livePlacements.some((spec) => spec.content),
    "graphics are live at the old size",
  );
  const settled = replayGraphics(
    run.transcript.subarray(0, quitAt),
    { columns: 70, rows: 20 },
    run.frameBoundaries,
  );
  const stale = settled.livePlacements.filter(
    (spec) => spec.row + spec.r - 1 > 20 || spec.col + spec.c - 1 > 70,
  );
  assert.deepEqual(stale, [], "no placement for the 100x30 layout survives the 70x20 resize");
  assert.deepEqual(analyze(run).leftoverImages, []);
});

void test("graphics are rebuilt for the new geometry after a resize", { skip }, () => {
  const run = scenario("cards", { steps: [{ at: 1.8, resize: [70, 20] }] });
  const resizeAt = run.stepOffsets.find((step) => step.at === 1.8).offset;
  const quitAt = run.stepOffsets.find((step) => step.at === 4).offset;
  const settled = replayGraphics(
    run.transcript.subarray(0, quitAt),
    { columns: 70, rows: 20 },
    run.frameBoundaries,
  );
  const rebuilt = settled.placementHistory.filter((spec) => spec.content && spec.offset > resizeAt);
  assert.ok(rebuilt.length >= 1, "card surfaces are placed again after the resize");
  const live = settled.livePlacements.filter((spec) => spec.content);
  assert.ok(live.length >= 1, "graphics are live at the new size");
  // The fixture's fixed 30-cell cards overflow a 70-column viewport, so only
  // the origin must be inside it.
  for (const spec of live) {
    assert.ok(spec.row <= 20 && spec.col <= 70, `placement ${spec.id} starts inside 70x20`);
  }
  assert.deepEqual(analyze(run).leftoverImages, []);
});

void test("a scrolling list reuses resident card images instead of re-uploading", { skip }, () => {
  const baseline = analyze(scenario("cards"));
  const replay = analyze(scenario("scroll"));
  assert.deepEqual(replay.violations, []);
  assert.ok(replay.frameCount > baseline.frameCount, "scroll steps produced extra frames");
  assert.equal(
    replay.contentUploads,
    baseline.contentUploads,
    "content-only updates keep their surfaces",
  );
  assert.deepEqual(replay.leftoverImages, []);
});

const intersects = (a, b) =>
  a.col < b.col + b.c && b.col < a.col + a.c && a.row < b.row + b.r && b.row < a.row + a.r;

void test("modal overlap adds and retires its own surface without leaking", { skip }, () => {
  const baseline = analyze(scenario("cards"));
  const run = scenario("modal");
  const replay = analyze(run);
  assert.equal(run.exit, 0);
  assert.deepEqual(replay.violations, []);
  assert.ok(replay.contentUploads > baseline.contentUploads, "the dialog gets its own surface");
  assert.ok(replay.placementHistory.filter((spec) => spec.content).every((spec) => spec.z < 0));
  assert.deepEqual(replay.leftoverPlacements, []);
});

// DEFECT (reported with SYTUI-3143): the dialog surface (anchored at 1,1) is
// stacked at z=-3, below the z=-2/-1 card images it covers, so the covered
// cards' images can draw over the dialog on a real terminal.
void test(
  "a modal surface stacks above every content image it overlaps",
  { skip, todo: "dialog surface z is below the covered card images" },
  () => {
    const replay = analyze(scenario("modal"));
    const specs = replay.placementHistory.filter((spec) => spec.content && spec.c > 0);
    const dialog = specs.find((spec) => spec.row === 1 && spec.col === 1);
    assert.ok(dialog, "dialog surface placed at the viewport origin");
    const covered = specs.filter(
      (spec) => spec !== dialog && spec.z > dialog.z && intersects(dialog, spec),
    );
    assert.deepEqual(covered, []);
  },
);

void test("rapid streaming updates keep image traffic bounded", { skip }, () => {
  const baseline = analyze(scenario("cards"));
  const replay = analyze(scenario("stream"));
  assert.deepEqual(replay.violations, []);
  assert.ok(replay.frameCount >= 20, "forty token updates are visible as many frames");
  assert.ok(
    replay.contentUploads <= baseline.contentUploads + 2,
    `forty tokens re-upload surfaces at most once (${replay.contentUploads} vs ${baseline.contentUploads})`,
  );
  const peak = Math.max(...replay.frames.map((frame) => frame.imagesResident));
  assert.ok(peak <= 4, `resident images stayed bounded (peak ${peak})`);
});

void test(
  "a paint change replaces the old surfaces and retires them in the same frame",
  { skip },
  () => {
    const baseline = analyze(scenario("cards"));
    const replay = analyze(scenario("replace"));
    assert.deepEqual(replay.violations, []);
    assert.ok(
      replay.contentUploads > baseline.contentUploads,
      "a changed surface needs a fresh upload",
    );
    const swap = replay.frames.find(
      (frame, index) => index < replay.frames.length - 1 && frame.uploads > 0 && frame.deletes > 0,
    );
    assert.ok(swap, "an upload frame also deletes the superseded placements");
    assert.deepEqual(replay.leftoverImages, []);
  },
);

void test("normal exit removes every image and restores the terminal", { skip }, () => {
  const run = scenario("cards");
  const replay = analyze(run);
  assert.equal(run.exit, 0);
  assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
  assert.equal(replay.altScreenExits, 1);
  assert.ok(text(run).endsWith(ALT_SCREEN_EXIT));
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  void test(`${signal} leaves no images behind and restores the terminal modes`, { skip }, () => {
    const run = runScenario("cards", { keepAlive: true, steps: [{ at: 2.2, signal }] });
    const replay = analyze(run);
    assert.equal(run.signal, signal, "the process re-raises the signal after cleanup");
    assert.ok(replay.contentUploads >= 1, "graphics were live when the signal arrived");
    assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
    assert.ok(text(run).endsWith(ALT_SCREEN_EXIT) && text(run).includes(MOUSE_OFF));
  });
}

void test(
  "an uncaught crash leaves no images behind and restores the terminal before the error",
  { skip },
  () => {
    const run = scenario("crash");
    const replay = analyze(run);
    assert.equal(run.exit, 1);
    assert.ok(replay.contentUploads >= 1);
    assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
    const restore = text(run).lastIndexOf(ALT_SCREEN_EXIT);
    assert.ok(restore >= 0 && restore < text(run).indexOf("qualification crash"));
  },
);

void test("SIGKILL cannot clean up: images stay resident (documented limit)", { skip }, () => {
  const run = runScenario("cards", { keepAlive: true, steps: [{ at: 2.2, signal: "SIGKILL" }] });
  const replay = analyze(run);
  assert.ok(replay.contentUploads >= 1);
  assert.equal(run.signal, "SIGKILL");
  assert.ok(
    replay.leftoverImages.length >= 1,
    "SIGKILL runs no handler, so the terminal keeps the images",
  );
});
