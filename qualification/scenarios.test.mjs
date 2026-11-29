// Headless Kitty-first qualification: a real sytui app runs under a PTY that
// behaves like a Kitty-class terminal (or one that never answers), and the raw
// output is replayed through the protocol model. Frame boundaries are idle
// gaps between PTY reads because this host does not yet emit mode 2026.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cardsCellProblems } from "./cards-cells.mjs";
import { noisePng } from "./fixtures/noise-png.mjs";
import { CONTENT_UPLOAD, ptySkip, runScenarioAsync } from "./harness.mjs";
import { decodeRgbaUploads, replayGraphics } from "./kitty-model.mjs";
import { renderCells } from "./screen-model.mjs";

const skip = ptySkip();
const SCENARIO_CONCURRENCY = 3;
// Pixel height of one terminal row in the harness's fake terminal; sans text lines are one row.
const CELL_HEIGHT = 22;
const VIEWPORT = Object.freeze({ columns: 100, rows: 30 });
const ALT_SCREEN_EXIT = "\u001b[?1049l";
const MOUSE_OFF = "\u001b[?1003l";

const analyze = (run, viewport = VIEWPORT) =>
  replayGraphics(run.transcript, viewport, run.frameBoundaries);
const text = (run) => run.transcript.toString("latin1");

// Each run takes ~4s of wall time; share one per scenario across assertions. The suite below runs
// a few tests at once, and a run is awaited by every test that needs it.
const runs = new Map();
function scenario(name, options = {}) {
  const key = `${name}:${JSON.stringify(options)}`;
  if (!runs.has(key)) {
    runs.set(key, runScenarioAsync(name, options));
  }
  return runs.get(key);
}

const intersects = (a, b) =>
  a.col < b.col + b.c && b.col < a.col + a.c && a.row < b.row + b.r && b.row < a.row + a.r;

const wide = (size) => Number(size.split("x")[0]) >= 1500;
// Rich media: Image (PNG: left half red, right half blue) and Canvas (green
// rectangle) share one column. Boxes are 16x4 cells; each is followed by a label
// so layout can be compared by position.
const MEDIA_BOXES = Object.freeze({
  image: { width: 16, height: 4, marker: "FALLIMG", label: "<-image" },
  canvas: { width: 16, height: 4, marker: "FALLCANVAS", label: "<-canvas" },
});
const ABSENT_ON_KITTY = ["ALTIMG", "FALLIMG", "ALTCANVAS", "FALLCANVAS"];

/** A one-line fallback is centred in its box: each offset within half a cell of the middle. */
function assertCentred(found, origin, box, what) {
  const offset = { row: found.row - origin.row, col: found.col - origin.col };
  const middle = { row: (box.height - 1) / 2, col: (box.width - box.text.length) / 2 };
  assert.ok(
    Math.abs(offset.row - middle.row) <= 0.5 && Math.abs(offset.col - middle.col) <= 0.5,
    `${what} is centred in its box: offset ${JSON.stringify(offset)}, middle ${JSON.stringify(middle)}`,
  );
}

/** 0-based {row, col} of the first occurrence of `needle` in the grid. */
function locate(rows, needle) {
  const row = rows.findIndex((line) => line.includes(needle));
  assert.ok(row >= 0, `${needle} is on screen`);
  return { row, col: rows[row].indexOf(needle) };
}

/** Box origin per component and label positions, read off a cell grid. */
function mediaLayout(rows) {
  const boxes = {};
  const labels = {};
  for (const [name, box] of Object.entries(MEDIA_BOXES)) {
    labels[name] = locate(rows, box.label);
    // The label sits one cell right of its box, on the box's first row.
    boxes[name] = {
      row: labels[name].row,
      col: labels[name].col - box.width - 1,
    };
  }
  return { boxes, labels };
}

const boxCells = (rows, origin, box) =>
  rows
    .slice(origin.row, origin.row + box.height)
    .map((line) => line.padEnd(origin.col + box.width).slice(origin.col, origin.col + box.width));

const near = (value, target) => Math.abs(value - target) <= 6;

function coverage(upload, placement, origin, box) {
  // Placement cells map linearly onto the uploaded surface.
  const cellW = upload.width / placement.c;
  const cellH = upload.height / placement.r;
  const left = Math.round((origin.col + 1 - placement.col) * cellW);
  const top = Math.round((origin.row + 1 - placement.row) * cellH);
  const counts = { red: 0, blue: 0, green: 0, opaque: 0, series: 0 };
  for (let y = top; y < Math.round(top + box.height * cellH); y += 1) {
    for (let x = left; x < Math.round(left + box.width * cellW); x += 1) {
      const at = (y * upload.width + x) * 4;
      const [r, g, b, a] = upload.rgba.subarray(at, at + 4);
      counts.opaque += a > 0 ? 1 : 0;
      counts.red += a === 255 && r > 200 && g < 60 && b < 60 ? 1 : 0;
      counts.blue += a === 255 && b > 200 && r < 60 && g < 60 ? 1 : 0;
      counts.green += a === 255 && g > 200 && r < 60 && b < 60 ? 1 : 0;
      // The first series colour of the chart palette, whatever the series kind.
      counts.series += a === 255 && near(r, 99) && near(g, 102) && near(b, 241) ? 1 : 0;
    }
  }
  return counts;
}
// Chart and the one-row line Chart (sparkline) the vector route draws the plot and
// series as canvas paths; the author's cellFallback
// is what the cell route shows. Boxes are 20x5 and 16x1 cells.
const CHART_BOXES = Object.freeze({
  chart: { width: 20, height: 5, label: "<-chart" },
  spark: { width: 16, height: 1, label: "<-spark" },
});
function sum(layers, key) {
  return layers.reduce((total, { counts }) => total + counts[key], 0);
}

// The runs are mostly the app idling for a few seconds, so a few tests share the wall clock.
void describe("graphics scenarios", { concurrency: SCENARIO_CONCURRENCY }, () => {
  void test(
    "startup paints the first cell layer without waiting for the proof, then upgrades to graphics",
    { skip },
    async () => {
      const run = await scenario("cards");
      const replay = analyze(run);
      assert.equal(run.exit, 0);
      assert.deepEqual(replay.violations, []);
      assert.deepEqual(replay.unmodelled, []);
      assert.ok(replay.contentUploads >= 1, "rich card surfaces must reach the terminal as images");
      // The first frame is not held for the probe replies; graphics follow once proven.
      const firstCells = text(run).indexOf("\u001b[2J");
      const firstUpload = text(run).search(new RegExp(CONTENT_UPLOAD, "u"));
      assert.ok(firstCells >= 0 && firstUpload > firstCells, "graphics follow the first layout");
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
    "startup without graphics proof stays on the cell route and shows the cards",
    { skip },
    async () => {
      const run = await runScenarioAsync("cards", { silent: true, term: "xterm-256color" });
      const replay = analyze(run);
      assert.equal(run.exit, 0);
      assert.equal(replay.commands.length, 0, "a non-graphics terminal must receive no APC at all");
      assert.deepEqual(cardsCellProblems(renderCells(run.transcript, VIEWPORT), VIEWPORT), []);
    },
  );

  void test(
    "a Kitty-named terminal that never answers probes ends with no content images",
    { skip },
    async () => {
      const run = await runScenarioAsync("cards", { silent: true });
      const replay = analyze(run);
      assert.equal(run.exit, 0);
      assert.equal(replay.contentUploads, 0);
      assert.deepEqual(replay.leftoverImages, []);
    },
  );

  void test(
    "the first graphics frame never exposes the media fallback layout",
    { skip },
    async () => {
      const run = await scenario("media");
      assert.equal(run.exit, 0);
      const output = text(run);
      const first = output.indexOf("\u001b[2J");
      assert.ok(first >= 0, "a visible frame is rendered");
      const next = output.indexOf("\u001b[2J", first + 4);
      const firstFrame = run.transcript.subarray(
        0,
        next < 0 ? run.stepOffsets.at(-1).offset : next,
      );
      const rows = renderCells(firstFrame, VIEWPORT).join("\n");
      assert.ok(
        rows.includes("<-image") && rows.includes("<-canvas"),
        "first cell layer has media labels",
      );
      assert.doesNotMatch(rows, /FALLIMG|ALTIMG|FALLCANVAS|ALTCANVAS/u);
      assert.ok(analyze(run).contentUploads > 0, "the Kitty model receives real graphics");
    },
  );

  void test("an unanswered startup probe still renders the media fallback", { skip }, async () => {
    const run = await scenario("media", { silent: true });
    assert.equal(run.exit, 0);
    assert.equal(analyze(run).contentUploads, 0);
    const rows = renderCells(run.transcript, VIEWPORT).join("\n");
    assert.match(rows, /FALLIMG/u);
    assert.match(rows, /FALLCANVAS/u);
  });

  void test("resize invalidates graphics laid out for the old geometry", { skip }, async () => {
    const run = await scenario("cards", { steps: [{ at: 1.8, resize: [70, 20] }] });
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

  void test("graphics are rebuilt for the new geometry after a resize", { skip }, async () => {
    const run = await scenario("cards", { steps: [{ at: 1.8, resize: [70, 20] }] });
    const resizeAt = run.stepOffsets.find((step) => step.at === 1.8).offset;
    const quitAt = run.stepOffsets.find((step) => step.at === 4).offset;
    const settled = replayGraphics(
      run.transcript.subarray(0, quitAt),
      { columns: 70, rows: 20 },
      run.frameBoundaries,
    );
    const rebuilt = settled.placementHistory.filter(
      (spec) => spec.content && spec.offset > resizeAt,
    );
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

  // Direct paint is grouped per owner but never across another surface in
  // painter order: each card's shadow and its surface are separate images and
  // the images stack left to right (shadow, card, next shadow, next card, ...).
  // Identical shadows and identical cards share one upload each. The card text is sans pixels,
  // one surface per line (one row tall) that stacks over its card and is not part of this contract.
  void test(
    "card shadows and surfaces stack in painter order, one pair per card",
    { skip },
    async () => {
      const replay = analyze(await scenario("cards"));
      const images = replay.placementHistory.filter(
        (spec) => spec.content && spec.c > 0 && spec.r > 1,
      );
      assert.equal(images.length, 6, "three cards, each with its own shadow and surface");
      const stacked = images.toSorted((a, b) => a.z - b.z);
      for (let index = 1; index < stacked.length; index += 1) {
        assert.ok(
          stacked[index].col >= stacked[index - 1].col,
          `image ${stacked[index].id} stacks above the ones to its left`,
        );
      }
      const paint = replay.frames
        .flatMap((frame) => frame.uploadSizes)
        .filter((size) => Number(size.split("x")[1]) > CELL_HEIGHT);
      assert.equal(paint.length, 2, "shadow and card each upload once for all three cards");
    },
  );

  void test(
    "a scrolling list reuses resident card images instead of re-uploading",
    { skip },
    async () => {
      const baseline = analyze(await scenario("cards"));
      const replay = analyze(await scenario("scroll"));
      assert.deepEqual(replay.violations, []);
      assert.ok(replay.frameCount > baseline.frameCount, "scroll steps produced extra frames");
      assert.equal(
        replay.contentUploads,
        baseline.contentUploads,
        "content-only updates keep their surfaces",
      );
      assert.deepEqual(replay.leftoverImages, []);
    },
  );

  void test(
    "modal overlap adds and retires its own surface without leaking",
    { skip },
    async () => {
      const baseline = analyze(await scenario("cards"));
      const run = await scenario("modal");
      const replay = analyze(run);
      assert.equal(run.exit, 0);
      assert.deepEqual(replay.violations, []);
      assert.ok(replay.contentUploads > baseline.contentUploads, "the dialog gets its own surface");
      assert.ok(replay.placementHistory.filter((spec) => spec.content).every((spec) => spec.z < 0));
      assert.deepEqual(replay.leftoverPlacements, []);
    },
  );

  // Kitty frees every image on CSI 2J, so opening or closing the dialog must not
  // clear the screen: only the startup paint does.
  void test("modal open and close emit no CSI 2J", { skip }, async () => {
    const baseline = analyze(await scenario("cards"));
    const run = await scenario("modal");
    const replay = analyze(run);
    assert.equal(run.exit, 0);
    assert.ok(replay.frames.length > baseline.frames.length, "the modal changes the screen");
    assert.equal(replay.clears.length, baseline.clears.length, "no clear beyond the startup paint");
  });

  // The dialog card is the topmost content image, and every image it overlaps
  // (cards, shadows) stacks below it.
  void test("a modal surface stacks above every content image it overlaps", { skip }, async () => {
    const replay = analyze(await scenario("modal"));
    const specs = replay.placementHistory.filter((spec) => spec.content && spec.c > 0);
    const dialog = specs.reduce((top, spec) => (spec.z > top.z ? spec : top));
    const covered = specs.filter(
      (spec) => spec !== dialog && spec.z > dialog.z && intersects(dialog, spec),
    );
    assert.deepEqual(covered, []);
    assert.ok(
      specs.some((spec) => spec !== dialog && intersects(dialog, spec)),
      "the dialog overlaps card images",
    );
  });

  // A busy screen of rounded cards under a modal dialog must degrade, never kill the app.
  void test("a modal over many rounded cards renders without failure", { skip }, async () => {
    const run = await scenario("busy", { cols: 150, rows: 45 });
    assert.equal(run.exit, 0);
    assert.equal(run.timedOut, false);
    assert.deepEqual(analyze(run, { columns: 150, rows: 45 }).violations, []);
    assert.ok(!text(run).includes("SYTUI_APP_FAILURE"));
  });

  // Opening the dialog used to re-rasterize the whole screen as full-width image
  // strips of card content (five 1500x154 uploads, 4 092 000 bytes in one frame). Card text now
  // stays in its own card surface, so the only screen-wide upload is the modal scrim: one flat
  // colour kept at the size it covers (a scaled-up image blurs at its edges), uploaded once and
  // split across frames by the upload budget. Every full-width upload must be that flat colour,
  // and the frames without it upload about as much as the initial render plus the dialog card.
  void test("a modal over many rounded cards uploads no full-width strips", { skip }, async () => {
    const run = await scenario("busy", { cols: 150, rows: 45 });
    const replay = analyze(run, { columns: 150, rows: 45 });
    const sizes = replay.frames.flatMap((frame) => frame.uploadSizes);
    assert.ok(sizes.length > 0, "the cards reach the terminal as images");
    const flat = [...decodeRgbaUploads(run.transcript).values()].filter(
      ({ width }) => width >= 1500,
    );
    assert.equal(flat.length, sizes.filter(wide).length, "each full-width upload is decoded");
    for (const { width, height, rgba } of flat) {
      const uniform = rgba.every((byte, index) => byte === rgba[index % 4]);
      assert.ok(uniform, `a ${width}x${height} full-width upload is a flat scrim, not card paint`);
    }
    const scrimHeight = flat.reduce((total, { height }) => total + height, 0);
    assert.ok(scrimHeight <= 45 * 22, `the scrim is uploaded once (${scrimHeight}px of strips)`);
    const cardBytes = (frame) =>
      frame.uploadBytes -
      frame.uploadSizes
        .filter(wide)
        .reduce((total, size) => total + size.split("x").reduce((a, b) => a * Number(b), 4), 0);
    const peak = Math.max(...replay.frames.map(cardBytes));
    assert.ok(peak < 2_000_000, `a frame uploads under 2 MB beside the scrim (peak ${peak} bytes)`);
  });

  void test("rapid streaming updates keep image traffic bounded", { skip }, async () => {
    const baseline = analyze(await scenario("cards"));
    const replay = analyze(await scenario("stream"));
    assert.deepEqual(replay.violations, []);
    assert.ok(replay.frameCount >= 20, "forty token updates are visible as many frames");
    assert.ok(
      replay.contentUploads <= baseline.contentUploads + 2,
      `forty tokens re-upload surfaces at most once (${replay.contentUploads} vs ${baseline.contentUploads})`,
    );
    // The card, its shadow and three sans text lines stay resident; a token edits them in place.
    const steady = replay.frames[Math.floor(replay.frameCount / 2)].imagesResident;
    const peak = Math.max(...replay.frames.map((frame) => frame.imagesResident));
    assert.ok(peak <= steady, `resident images never outgrew the steady ${steady} (peak ${peak})`);
  });

  void test(
    "a paint change replaces the old surfaces and retires them in the same frame",
    { skip },
    async () => {
      const baseline = analyze(await scenario("cards"));
      const replay = analyze(await scenario("replace"));
      assert.deepEqual(replay.violations, []);
      assert.ok(
        replay.contentUploads > baseline.contentUploads,
        "a changed surface needs a fresh upload",
      );
      const swap = replay.frames.find(
        (frame, index) =>
          index < replay.frames.length - 1 && frame.uploads > 0 && frame.deletes > 0,
      );
      assert.ok(swap, "an upload frame also deletes the superseded placements");
      assert.deepEqual(replay.leftoverImages, []);
    },
  );

  void test("normal exit removes every image and restores the terminal", { skip }, async () => {
    const run = await scenario("cards");
    const replay = analyze(run);
    assert.equal(run.exit, 0);
    assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
    assert.equal(replay.altScreenExits, 1);
    assert.ok(text(run).endsWith(ALT_SCREEN_EXIT));
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    void test(
      `${signal} leaves no images behind and restores the terminal modes`,
      { skip },
      async () => {
        const run = await runScenarioAsync("cards", {
          keepAlive: true,
          steps: [{ signal }],
        });
        const replay = analyze(run);
        assert.equal(run.signal, signal, "the process re-raises the signal after cleanup");
        assert.ok(replay.contentUploads >= 1, "graphics were live when the signal arrived");
        assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
        assert.ok(text(run).endsWith(ALT_SCREEN_EXIT) && text(run).includes(MOUSE_OFF));
      },
    );
  }

  void test(
    "an uncaught crash leaves no images behind and restores the terminal before the error",
    { skip },
    async () => {
      const run = await scenario("crash");
      const replay = analyze(run);
      assert.equal(run.exit, 1);
      assert.ok(replay.contentUploads >= 1);
      assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
      const restore = text(run).lastIndexOf(ALT_SCREEN_EXIT);
      assert.ok(restore >= 0 && restore < text(run).indexOf("qualification crash"));
    },
  );

  void test(
    "SIGKILL cannot clean up: images stay resident (documented limit)",
    { skip },
    async () => {
      const run = await runScenarioAsync("cards", {
        keepAlive: true,
        steps: [{ signal: "SIGKILL" }],
      });
      const replay = analyze(run);
      assert.ok(replay.contentUploads >= 1);
      assert.equal(run.signal, "SIGKILL");
      assert.ok(
        replay.leftoverImages.length >= 1,
        "SIGKILL runs no handler, so the terminal keeps the images",
      );
    },
  );

  void test(
    "image and canvas take the graphics layer on Kitty and fall back on cells",
    { skip },
    async () => {
      const cellRun = await scenario("media", { env: { SYTUI_RENDERER: "cell" } });
      const kittyRun = await scenario("media");
      assert.equal(cellRun.exit, 0);
      assert.equal(kittyRun.exit, 0);

      // Forced cell route: even a terminal that answers graphics probes gets no APC,
      // and each box shows its author fallback text.
      assert.equal(analyze(cellRun).commands.length, 0, "SYTUI_RENDERER=cell sends no graphics");
      const cellRows = renderCells(cellRun.transcript, VIEWPORT);
      const cellLayout = mediaLayout(cellRows);
      for (const [name, box] of Object.entries(MEDIA_BOXES)) {
        assertCentred(
          locate(cellRows, box.marker),
          cellLayout.boxes[name],
          { ...box, text: box.marker },
          `${name} fallback text`,
        );
      }
      assert.ok(!cellRows.join("\n").includes("ALT"), "author fallback replaces alt text");

      // Kitty route.
      const replay = analyze(kittyRun);
      assert.deepEqual(replay.violations, []);
      assert.deepEqual(replay.unmodelled, []);
      const surfaces = replay.placementHistory.filter((spec) => spec.content);
      assert.ok(surfaces.length >= 1, "media surfaces are placed as content images");
      const kittyRows = renderCells(kittyRun.transcript, VIEWPORT);
      assert.deepEqual(
        mediaLayout(kittyRows),
        cellLayout,
        "layout rects are identical on the Kitty and cell routes",
      );
      const screen = kittyRows.join("\n");
      for (const hidden of ABSENT_ON_KITTY) {
        assert.ok(!screen.includes(hidden), `${hidden} is concealed on the Kitty route`);
      }
      for (const [name, box] of Object.entries(MEDIA_BOXES)) {
        assert.deepEqual(
          boxCells(kittyRows, cellLayout.boxes[name], box).map((line) => line.trim()),
          Array(box.height).fill(""),
          `${name} box holds no cell text under the graphics layer`,
        );
      }

      // The uploaded raster carries the actual pixels of every box.
      const uploads = decodeRgbaUploads(kittyRun.transcript);
      const painted = surfaces.map((placement) => ({
        placement,
        upload: uploads.get(placement.id),
      }));
      assert.ok(
        painted.every(({ upload }) => upload),
        "every placed surface was uploaded",
      );
      const covering = (name) => {
        const box = MEDIA_BOXES[name];
        const origin = cellLayout.boxes[name];
        return painted
          .filter(
            ({ placement }) =>
              placement.col <= origin.col + 1 &&
              placement.row <= origin.row + 1 &&
              placement.col + placement.c >= origin.col + 1 + box.width &&
              placement.row + placement.r >= origin.row + 1 + box.height,
          )
          .map(({ placement, upload }) => ({
            placement,
            z: placement.z,
            counts: coverage(upload, placement, origin, box),
          }));
      };
      const image = covering("image");
      const canvas = covering("canvas");
      for (const layers of [image, canvas]) {
        assert.ok(layers.length >= 1, "a surface covers the box");
        assert.ok(
          layers.every(({ z }) => z < 0),
          "surfaces sit below text",
        );
      }
      assert.ok(
        sum(image, "red") > 0 && sum(image, "blue") > 0,
        "image shows its red and blue halves",
      );
      assert.ok(sum(canvas, "green") > 0, "canvas shows its green shape");
      assert.equal(sum(canvas, "red") + sum(canvas, "blue"), 0, "canvas box has no image pixels");
    },
  );

  void test(
    "chart and sparkline draw vector paths on Kitty and keep their cell plots on cells",
    { skip },
    async () => {
      const cellRun = await scenario("charts", { env: { SYTUI_RENDERER: "cell" } });
      const kittyRun = await scenario("charts");
      assert.equal(cellRun.exit, 0);
      assert.equal(kittyRun.exit, 0);

      assert.equal(analyze(cellRun).commands.length, 0, "SYTUI_RENDERER=cell sends no graphics");
      const cellRows = renderCells(cellRun.transcript, VIEWPORT);
      const origins = Object.fromEntries(
        Object.entries(CHART_BOXES).map(([name, box]) => {
          const label = locate(cellRows, box.label);
          return [name, { row: label.row, col: label.col - box.width - 1 }];
        }),
      );
      assert.ok(
        cellRows.join("\n").includes("FALLCHART"),
        "the author's chart fallback is the cell route",
      );
      assertCentred(
        locate(cellRows, "FALLCHART"),
        origins.chart,
        { ...CHART_BOXES.chart, text: "FALLCHART" },
        "chart fallback",
      );
      assert.match(
        boxCells(cellRows, origins.spark, CHART_BOXES.spark).join(""),
        /[▁▂▃▄▅▆▇█]{4}/u,
        "sparkline keeps its block plot on cells",
      );

      const replay = analyze(kittyRun);
      assert.deepEqual(replay.violations, []);
      assert.deepEqual(replay.unmodelled, []);
      const surfaces = replay.placementHistory.filter((spec) => spec.content);
      assert.ok(surfaces.length >= 1, "chart surfaces are placed as content images");
      const kittyRows = renderCells(kittyRun.transcript, VIEWPORT);
      for (const [name, box] of Object.entries(CHART_BOXES)) {
        assert.deepEqual(
          locate(kittyRows, box.label),
          locate(cellRows, box.label),
          `${name} label is laid out identically on both routes`,
        );
        assert.deepEqual(
          boxCells(kittyRows, origins[name], box).map((line) => line.trim()),
          Array(box.height).fill(""),
          `${name} box holds no cell text under the graphics layer`,
        );
      }
      assert.ok(!kittyRows.join("\n").includes("FALLCHART"), "fallback is concealed on Kitty");

      const uploads = decodeRgbaUploads(kittyRun.transcript);
      const painted = surfaces.map((placement) => ({
        placement,
        upload: uploads.get(placement.id),
      }));
      assert.ok(
        painted.every(({ upload }) => upload),
        "every placed surface was uploaded",
      );
      const covering = (name) => {
        const box = CHART_BOXES[name];
        const origin = origins[name];
        return painted
          .filter(
            ({ placement }) =>
              placement.col <= origin.col + 1 &&
              placement.row <= origin.row + 1 &&
              placement.col + placement.c >= origin.col + 1 + box.width &&
              placement.row + placement.r >= origin.row + 1 + box.height,
          )
          .map(({ placement, upload }) => ({
            placement,
            z: placement.z,
            counts: coverage(upload, placement, origin, box),
          }));
      };
      const chart = covering("chart");
      const spark = covering("spark");
      for (const layers of [chart, spark]) {
        assert.ok(layers.length >= 1, "a surface covers the box");
        assert.ok(
          layers.every(({ z }) => z < 0),
          "surfaces sit below text",
        );
      }
      assert.ok(sum(chart, "series") > 0, "chart draws its bar series in the series color");
      assert.ok(sum(spark, "series") > 0, "sparkline draws its line in the series color");
      // A one-row line is far less ink than a five-row bar chart.
      assert.ok(sum(spark, "series") < sum(chart, "series"), "the sparkline is a line, not bars");
    },
  );

  void test(
    "a half-mebibyte PNG crosses the wire and renders on the Kitty route",
    { skip },
    async () => {
      // The fixture payload must exceed the old 64 KiB byte-property cap by a wide margin.
      assert.ok(noisePng(360, 360).length > 500_000);
      const run = await scenario("media-large");
      assert.equal(run.exit, 0);
      const replay = analyze(run);
      assert.deepEqual(replay.violations, []);
      assert.deepEqual(replay.unmodelled, []);
      const surfaces = replay.placementHistory.filter((spec) => spec.content);
      assert.ok(surfaces.length >= 1, "the image is placed as a content surface");
      const rows = renderCells(run.transcript, VIEWPORT);
      const screen = rows.join("\n");
      for (const hidden of ["ALTBIG", "FALLBIG"]) {
        assert.ok(!screen.includes(hidden), `${hidden} is concealed on the Kitty route`);
      }
      const label = locate(rows, "<-big");
      const uploads = decodeRgbaUploads(run.transcript);
      const colors = new Set();
      for (const placement of surfaces) {
        const upload = uploads.get(placement.id);
        assert.ok(upload, "the placed surface was uploaded");
        const cellW = upload.width / placement.c;
        const cellH = upload.height / placement.r;
        const left = Math.round((label.col - 16 - placement.col) * cellW);
        const top = Math.round((label.row + 1 - placement.row) * cellH);
        for (let y = top; y < Math.round(top + 4 * cellH); y += 1) {
          for (let x = left; x < Math.round(left + 16 * cellW); x += 1) {
            const at = (y * upload.width + x) * 4;
            if (upload.rgba[at + 3] === 255) colors.add(upload.rgba.readUInt32LE(at));
          }
        }
      }
      // A decoded noise photo has thousands of distinct colors; a blank or fallback box has none.
      assert.ok(colors.size > 1000, `the decoded PNG pixels reach the terminal (${colors.size})`);
    },
  );
});
