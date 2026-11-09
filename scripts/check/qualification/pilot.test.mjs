// Qualification of the six-family baseline (fixtures/pilot-app.mjs): Button, Input,
// Checkbox, List, Tabs and Dialog authored only through public `sytui/ui`
// components, in three presentations. Each page starts on the Kitty route and
// stays inside the graphics protocol; the forced cell route is compared with a
// text golden, and the resolved cell backgrounds prove the explicit replacement
// leaves no first-party fill while a custom palette shares none with the default.
//
// Requires `npm run build` and the native host build. Refresh the goldens with
// SYTUI_QUAL_UPDATE=1 after an intended appearance change and review the diff.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { appNode, ptyUnavailableReason, runInPty } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { renderStyledCells } from "./screen-model.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const APP = join(HERE, "fixtures", "pilot-app.mjs");
const skip = ptyUnavailableReason() ?? false;
const COLUMNS = 110;
const ROWS = 24;
const SETTLE_SECONDS = 6;
const viewport = { columns: COLUMNS, rows: ROWS };
const golden = (page, presentation) =>
  join(HERE, "fixtures", "golden", `pilot-${page}-${presentation}-cell-${COLUMNS}x${ROWS}.txt`);

const runs = new Map();
function pilot(page, presentation, { cell = false } = {}) {
  const key = `${page}:${presentation}:${cell}`;
  if (!runs.has(key)) {
    runs.set(
      key,
      runInPty([appNode() ?? "node", APP, "--page", page, "--presentation", presentation], {
        cols: COLUMNS,
        rows: ROWS,
        term: cell ? "xterm-256color" : "xterm-kitty",
        env: cell ? { SYTUI_RENDERER: "cell", COLORTERM: "truecolor" } : { COLORTERM: "truecolor" },
        steps: [{ at: SETTLE_SECONDS, send: "\u0003" }],
        timeoutSeconds: SETTLE_SECONDS + 15,
      }),
    );
  }
  return runs.get(key);
}

const PAGES = [
  ["controls", "default"],
  ["controls", "custom"],
  ["controls", "replaced"],
  ["dialog", "default"],
];

for (const [page, presentation] of PAGES) {
  void test(`pilot ${page}/${presentation} stays on the Kitty route`, { skip }, () => {
    const run = pilot(page, presentation);
    assert.equal(run.exit, 0, "the page exits cleanly on Ctrl-C");
    const replay = replayGraphics(run.transcript, viewport, run.frameBoundaries);
    assert.deepEqual(replay.violations, []);
    assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
  });

  void test(`pilot ${page}/${presentation} cell route matches its golden`, { skip }, () => {
    const run = pilot(page, presentation, { cell: true });
    assert.equal(run.exit, 0);
    assert.equal(
      replayGraphics(run.transcript, viewport, run.frameBoundaries).commands.length,
      0,
      "SYTUI_RENDERER=cell sends no graphics bytes",
    );
    const rows = `${renderStyledCells(run.transcript, viewport).rows.join("\n")}\n`;
    if (process.env.SYTUI_QUAL_UPDATE === "1") {
      writeFileSync(golden(page, presentation), rows);
    }
    assert.equal(rows, readFileSync(golden(page, presentation), "utf8"));
  });
}

const fills = (page, presentation) =>
  new Set(
    renderStyledCells(pilot(page, presentation, { cell: true }).transcript, viewport)
      .backgrounds.flat()
      .filter((color) => color !== null),
  );

void test("pilot replaced presentation paints no cell background", { skip }, () => {
  assert.deepEqual([...fills("controls", "replaced")], []);
});

void test(
  "pilot default presentation fills its controls and custom shares no fill",
  { skip },
  () => {
    const defaults = fills("controls", "default");
    const custom = fills("controls", "custom");
    assert.ok(defaults.size >= 3, `default presentation fills: ${[...defaults].join(" ")}`);
    assert.ok(custom.size >= 3, `custom presentation fills: ${[...custom].join(" ")}`);
    assert.deepEqual(
      [...defaults].filter((color) => custom.has(color)),
      [],
      "the custom palette replaces every default fill",
    );
  },
);
