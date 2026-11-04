// Qualification of the optional reference compositions (fixtures/reference-app.mjs):
// controls/settings on AppShell, searchable list/detail on ResponsiveShell and
// SplitPane, and an agent transcript with its composer. Each starts on the Kitty
// route and stays inside the graphics protocol; the forced cell route is
// compared with a text golden. For settings, the explicit replacement paints no
// cell fill and a custom palette shares no fill with the default.
//
// These are headless protocol and cell checks. They are not physical-terminal
// captures and prove nothing about a real emulator.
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
const APP = join(HERE, "fixtures", "reference-app.mjs");
const skip = ptyUnavailableReason() ?? false;
const COLUMNS = 100;
const ROWS = 26;
const SETTLE_SECONDS = 6;
const viewport = { columns: COLUMNS, rows: ROWS };
const golden = (composition, presentation) =>
  join(
    HERE,
    "fixtures",
    "golden",
    `reference-${composition}-${presentation}-cell-${COLUMNS}x${ROWS}.txt`,
  );

const runs = new Map();
function reference(composition, presentation, { cell = false } = {}) {
  const key = `${composition}:${presentation}:${cell}`;
  if (!runs.has(key)) {
    runs.set(
      key,
      runInPty(
        [appNode() ?? "node", APP, "--composition", composition, "--presentation", presentation],
        {
          cols: COLUMNS,
          rows: ROWS,
          term: cell ? "xterm-256color" : "xterm-kitty",
          env: cell
            ? { SYTUI_RENDERER: "cell", COLORTERM: "truecolor" }
            : { COLORTERM: "truecolor" },
          steps: [{ at: SETTLE_SECONDS, send: "\u0003" }],
          timeoutSeconds: SETTLE_SECONDS + 15,
        },
      ),
    );
  }
  return runs.get(key);
}

const KITTY = [
  ["settings", "default"],
  ["settings", "custom"],
  ["settings", "replaced"],
  ["search", "default"],
  ["chat", "default"],
];
const CELL = [
  ["settings", "default"],
  ["settings", "replaced"],
  ["search", "default"],
  ["chat", "default"],
];

for (const [composition, presentation] of KITTY) {
  void test(`reference ${composition}/${presentation} stays on the Kitty route`, { skip }, () => {
    const run = reference(composition, presentation);
    assert.equal(run.exit, 0, "the page exits cleanly on Ctrl-C");
    const replay = replayGraphics(run.transcript, viewport, run.frameBoundaries);
    assert.deepEqual(replay.violations, []);
    assert.deepEqual([replay.leftoverImages, replay.leftoverPlacements], [[], []]);
  });
}

for (const [composition, presentation] of CELL) {
  void test(
    `reference ${composition}/${presentation} cell route matches its golden`,
    { skip },
    () => {
      const run = reference(composition, presentation, { cell: true });
      assert.equal(run.exit, 0);
      assert.equal(
        replayGraphics(run.transcript, viewport, run.frameBoundaries).commands.length,
        0,
        "SYTUI_RENDERER=cell sends no graphics bytes",
      );
      const rows = `${renderStyledCells(run.transcript, viewport).rows.join("\n")}\n`;
      if (process.env.SYTUI_QUAL_UPDATE === "1") {
        writeFileSync(golden(composition, presentation), rows);
      }
      assert.equal(rows, readFileSync(golden(composition, presentation), "utf8"));
    },
  );
}

const fills = (presentation) =>
  new Set(
    renderStyledCells(reference("settings", presentation, { cell: true }).transcript, viewport)
      .backgrounds.flat()
      .filter((color) => color !== null),
  );

void test("reference settings replaced presentation paints no cell background", { skip }, () => {
  assert.deepEqual([...fills("replaced")], []);
});

void test("reference settings custom palette shares no fill with the default", { skip }, () => {
  const defaults = fills("default");
  assert.ok(defaults.size >= 3, `default fills: ${[...defaults].join(" ")}`);
  const custom = reference("settings", "custom", { cell: true });
  const customFills = new Set(
    renderStyledCells(custom.transcript, viewport)
      .backgrounds.flat()
      .filter((color) => color !== null),
  );
  assert.ok(customFills.size >= 3, `custom fills: ${[...customFills].join(" ")}`);
  assert.deepEqual(
    [...defaults].filter((color) => customFills.has(color)),
    [],
  );
});
